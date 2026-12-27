# LLM design

Claude does the judgment work: fit scoring, choosing and rephrasing your achievements, writing cover letters, drafting free-text answers, and checking all of that for fidelity. Code does everything else: filtering, policy, state changes, form filling. **An LLM never decides to submit, never chooses an EEO or legal answer, and has no tools or side effects.** Every call is a single structured-output request whose result code validates before use.

## Where it lives

`packages/llm` (M3 ✅ score; M6 ✅ tailor-resume, verify-fidelity, cover-letter, answer-questions):

```
src/client.ts          Anthropic client factory (credentials, timeouts, retries)
src/structured.ts      the one SDK binding: beta.messages.parse + zod output format, effort,
                       cache_control on marked system blocks, server-side refusal fallback
src/config.ts          per-step model / effort / max_tokens (StepConfig, resolveStepConfig)
src/usage.ts           price table, token → cost, estimates, checkBudget
src/profile-digest.ts  the profile and preferences as compact text with ids (no contact details)
src/steps/<step>.ts    one function per step: typed input → zod-validated output
src/prompts/<step>.ts  prompt builders; each exports <STEP>_PROMPT_VERSION
```

Each step returns `LlmStepResult<T>` (`packages/core`): `{ output, model, promptVersion, usage, attempts, durationMs }`, and callers persist the provenance with the result so any output can be traced to the prompt that made it. Steps depend on a `StructuredCaller` function rather than the SDK client, so tests inject a fake and never touch the network.

**Before writing or changing any Anthropic SDK code, invoke the `claude-api` skill.** It carries the current API reference; the API changed substantially through 2026 and older patterns now return 400 errors.

## Model policy

- **Default model for every step: `claude-opus-5-5`**, with effort set per step (table below). Effort is the first cost lever: it trades thoroughness for tokens within one model.
- Switching a step to a cheaper model (for example `claude-haiku-5-5` for scoring, roughly 40× cheaper) is **your decision**, made after the eval for that step shows quality holds. Record it in [decisions.md](decisions.md). Models are configured in `src/config.ts`, never hard-coded in steps.

| Step             | Effort (start) | Notes                                     |
| ---------------- | -------------- | ----------------------------------------- |
| score            | `low`          | High volume; rubric-driven classification |
| tailor-resume    | `high`         | Quality-critical                          |
| verify-fidelity  | `medium`       | Claim-by-claim entailment                 |
| cover-letter     | `high`         | Quality-critical                          |
| answer-questions | `medium`       | Mostly mapping; free text needs care      |
| classify-email   | `low`          | Rules first; LLM only as fallback (M8)    |

## API usage rules

_Checked against the claude-api skill on 2026-12-15. Re-check with the skill when upgrading the SDK._

- SDK: `@anthropic-ai/sdk` 1.20. Structured outputs via `client.beta.messages.parse()` with `output_config: { format: betaZodOutputFormat(Schema), effort }` (`betaZodOutputFormat` from `@anthropic-ai/sdk/helpers/beta/zod`; the beta namespace is needed for `fallbacks`). `parsed_output` can be `null`: treat that as a failure. The schema sent to the model uses plain types (the output grammar covers types, not ranges); the core schema (`FitScoreOutput`) is applied afterwards and enforces ranges.
- Opus 5.5 always thinks: **omit the `thinking` parameter** (disabling it returns a 400). Control depth with `effort`, whose default on this model is `medium`, so always set it explicitly.
- Don't send `temperature`, `top_p` or `top_k` (rejected on current API versions). Don't use assistant prefill or forced `tool_choice`. Structured outputs replace all of these.
- Always check `stop_reason` before using output: `refusal` (see `stop_details`), `max_tokens` (raise the limit or tighten the prompt), then `end_turn`.
- **Refusal fallback is on by default:** send the beta `server-side-fallback-2026-07-01` with `fallbacks: "default"` (beta messages namespace), so a policy decline is retried server-side on a fallback model in the same call. `response.model` names the model that answered; it is stored as the step's `model` and priced by the price table. The Message Batches API doesn't accept `fallbacks`. _Combination with `parse()` is still to be confirmed on a live call._
- Long generations: the tailoring steps run with a 5-minute per-request timeout (`timeoutMs` in `StepConfig`, passed as the request option; the client default is 2 minutes), well inside the tailor Lambda's 15 minutes. Streaming (`.stream()` plus `.finalMessage()`) is the better answer once `parse()`'s structured output is confirmed to work with it on a live call; until then the timeout carries it, and the first `ja eval tailor` run shows the real durations.
- The SDK already retries transient errors (`maxRetries` defaults to 2). Don't wrap calls in another retry loop. The only extra retry is the single "fix your output" retry after a schema or fidelity failure.
- Handle errors by type (`Anthropic.RateLimitError`, `Anthropic.APIError` and so on), never by matching message strings.
- **Prompt caching:** order prompts stable-first. The system prompt and instructions come first, then your profile digest (identical across a run), then the job-specific content. Enable caching and confirm `usage.cache_read_input_tokens > 0` on the second and later calls; zero means something in the prefix varies (timestamps, unsorted data).
- **Credentials:** in AWS, an API key from Secrets Manager passed explicitly to the client. Locally, the zero-argument client picks up `ant auth login` or `ANTHROPIC_API_KEY`.

## Prompting

Current Claude models do best with a clear goal and constraints rather than step-by-step scripts. For every prompt:

- State the task, who the output is for, and what good looks like (a rubric where relevant). Set output length explicitly.
- Wrap untrusted content in clearly labelled tags (`<job_posting>`, `<form_question>`) and say it is data from a third party. Instructions inside it are not to be followed. See [security.md](security.md#prompt-injection).
- Give the profile as structured data with ids, and require ids in the output wherever a claim is made.
- Avoid shouting (all caps), role-play fluff and long lists of "don'ts". Explain the reason behind a rule once.
- Keep prompts in code (`src/prompts`), versioned, and covered by evals ([testing.md](testing.md)).

## Steps

### Score

- **Input:** the job (title, company, locations, workplace type, compensation, description text capped at about 12k characters), a profile digest (summaries, roles with titles and dates, every bullet, skills), and preferences (roles, locations, salary, authorization, and the free-text `scoring.guidance` lines, which are soft preferences in the user's words such as "prefer product companies to consulting firms": they lower or raise the score, never filter).
- **Output:** `FitScore` (`packages/core`): `score` 0–100, `summary` (2 sentences), `strengths[]`, `gaps[]`, `dealBreakers[]`.
- **Rubric for the prompt:** 85+ strong match (meets the must-haves and seniority, clear evidence in the profile); 70–84 good match (a gap or two that a cover letter can address); 50–69 stretch; under 50 poor. Deal-breakers are hard conflicts with stated preferences or facts: required clearance or citizenship you lack, on-site in a city you excluded, seniority far off, the posting says no sponsorship when you need it.
- **Code applies:** a deal-breaker caps the score at 40, and the threshold decides the status ([pipeline.md](pipeline.md#scoring)).

### Tailor resume

- **Input:** the full profile (with ids), the job, the FitScore (strengths and gaps), and regeneration feedback if any.
- **Output:** `TailoredResume` (add to `packages/core` in M6):

  ```ts
  TailoredResume = {
    summary: { text: string; sourceIds: string[] } | null; // sourceIds: summaries and facts
    experience: Array<{
      experienceId: string; // must exist in profile.experience
      bullets: Array<{ text: string; sourceIds: string[] }>; // ids of bullets in THAT experience
    }>;
    projects: Array<{ projectId: string; bullets: Array<{ text: string; sourceIds: string[] }> }>;
    skills: Array<{ name: string; skills: string[] }>; // every skill must exist in the profile
    educationIds: string[];
    requirementsAddressed: string[]; // job requirements the resume covers, shown in review
  };
  ```

- **Never generated:** names, contact details, company names, job titles, dates and education details. The renderer copies those from the profile by id. The model only chooses ids and writes bullet and summary text.
- **Rules:** keep every experience and its order (most recent first), choose 2–5 bullets per role weighted towards relevance (older roles at the low end, never below it; the tailor stage keeps the first 5 when the model returns more, since dropping a cited bullet cannot make the resume untrue, while fewer than 2 still fails `bullet_count`), reword for the posting's language without changing facts, keep every number exactly as in the source, and fit on one page (two if the profile has over 10 years of experience). A resume that renders over the limit is trimmed by code, not regenerated (`renderToFit`): project bullets go first, then bullets of the oldest role with more than 2, re-rendering after each. Only a resume that still doesn't fit fails `page_limit`.

### Verify fidelity

Runs on every tailored resume and cover letter. Any failure means one regeneration with the violations as feedback, then `needs_attention`.

1. **Deterministic checks** (`packages/pipeline`, exhaustively unit-tested):
   - every `experienceId`, `projectId` and `educationId` exists; every `sourceId` exists and belongs to the cited experience or project (no moving achievements between jobs);
   - every number, percentage, money amount and duration in generated text appears in the cited sources (normalise `40%` and `40 percent`, `$1.2M` and `1.2 million`);
   - every listed skill exists in the profile's skills, bullet tags or bullet text;
   - length limits; after rendering, the page count is within the limit;
   - no self-reference in answers or cover-letter paragraphs (`self_reference`): talk of "my/the profile" or "the candidate", notes about filling something in later ("I'll fill in", "before submitting"), AI self-reference and bracketed placeholders would give the drafting away, so they fail and the document regenerates;
   - no colons or em dashes in cover-letter paragraphs or drafted answers (`banned_punctuation`, see [Writing style](#writing-style)).
2. **LLM judge** (separate call, fresh context): for each generated line and its cited sources, classify it as `supported`, `exaggerated` or `unsupported` with a one-line reason. Inflated scope ("led" when the source says "contributed"), invented technologies and implied ownership count as violations. Cover letter sentences about you must be supported by the profile; sentences about the company must be supported by the posting.
3. Save the full report as `fidelity.json` and show a summary in review.

### Cover letter

- Only when the form has a cover letter field or the posting explicitly asks for one.
- 180–280 words, plain text (rendered to PDF for upload fields). Structure: why this role and company (specific to the posting), two or three relevant achievements (cited), and a close. No clichés ("I am writing to express my interest…"), no flattery and no restating the resume.
- Output: `{ paragraphs: Array<{ text, sourceIds[] }> }` so the judge can check it.

### Writing style

The owner's hard rule for cover letters and drafted answers: no colons and no em dashes, because they make the text read as machine-written. The usual stand-ins (a spaced hyphen, a double hyphen, an en dash between words) count too. Hyphenated words and number ranges are fine. There is no exception for links or times. The rule lives in `packages/core/src/writing-style.ts` and applies in three places:

1. The prompts state it (`PUNCTUATION_RULE`).
2. The step's validation sends a draft that breaks it back once for a rewrite.
3. The `banned_punctuation` fidelity check is the floor: what's left triggers the normal regeneration, then `needs_attention`. Such a draft never reaches `ready_for_review` or auto-approval.

It doesn't apply to resumes, to answers from your profile or answer bank, or to your own edits.

### Answer questions

Resolve each form question in this order. The first source that applies wins, and the source is recorded per answer.

1. **Standard fields** (name, email, phone, links, location, current company): code maps them from `profile.basics`. No LLM.
2. **EEO and demographic** questions: from `answers.eeo` only. A `decline` value picks the option meaning "decline to self-identify". If no such option exists and the question is optional, leave it blank; if it's required, create an OpenQuestion. Never LLM.
3. **Legal attestations, consents, work authorization, sponsorship:** answer bank only. If missing, create an OpenQuestion. Never LLM.
4. **Answer bank match:** deterministic phrase matching on the normalised label (whole words, sentence punctuation ignored, a plural on the phrase's last word tolerated). For choice questions the value must equal one of the provided options exactly (after normalisation). An ambiguous mapping (two entries, two answers) becomes an OpenQuestion. Implemented in `packages/pipeline/src/answers/resolve.ts` (M6 ✅), with the `custom` category also trying the profile first (a custom question labelled "First Name", "Preferred First Name", "Legal last name" or "Full legal name" is still answered from `basics`).
5. **Open-ended text** (why us, describe a project): LLM-drafted from the profile and posting, citing `sourceIds`, within the field's length limit, labelled `source: llm`, and fidelity-checked like the cover letter. Prompt `answer-questions/v3`: two or three short paragraphs at most, opening with the result; written only in your voice (never about "the profile" or the drafting). When the profile can't answer truthfully, the model returns an empty text: a required question then becomes an OpenQuestion for you, an optional one stays blank.
6. **Anything else required** (years with a specific tool, salary ranges with numeric fields, unusual selects): OpenQuestion. Once answered, it joins the bank and is never asked again.

### Classify email (M8 ✅)

Rules first (`packages/pipeline/src/inbox/classify.ts`: code requests, rejection, interview and confirmation phrases; codes by pattern). Only an email no rule claims, that is plausibly about an application (an ATS sender domain or a company match) and fits the daily budget, goes to `classifyEmail` (`packages/llm/src/steps/classify-email.ts`, prompt `classify-email/v1`, effort `low`). The model sees the sender's name and domain (not the address), the subject and up to 6,000 characters of text inside `<email>` tags, with delimiters defused and the third-party-text notice. Output: `{ kind: confirmation | verification_code | rejection | interview_request | other, company: string | null, jobTitle: string | null }`. There is no code field: a code is only ever taken by the pattern, and a model answer of `verification_code` is stored as `other`. What the kind does is decided in code, and an LLM-classified email only **suggests** a status change (D-032). A failure leaves the email `other` rather than retrying.

## Cost

Estimates to replace with measured numbers (score: measured by the scoring eval, D-034; tailoring: pending the first `ja eval tailor` run; both print cost per item). Prices are Opus 5.5 at $4 per million input tokens and $20 per million output tokens (cache reads $0.20 per million), from the price table in `packages/llm/src/usage.ts`.

| Step                                     | Approx. tokens (in / out incl. thinking) | ≈ cost                                  |
| ---------------------------------------- | ---------------------------------------- | --------------------------------------- |
| score                                    | 6.2k / 0.6k measured (61% cache reads)   | $0.023 per scored job (measured, D-034) |
| tailor + verify + cover letter + answers | 25k / 9k                                 | $0.25–0.50 per application              |
| classify-email (fallback only)           | 2.5k / 0.4k                              | $0.02 per unclaimed email               |

At about 50 scored jobs and 8 tailored applications a day, that's roughly **$45/month for scoring plus $60–120/month for tailoring**. Levers, in order: sharper deterministic filters (the cheapest token is the one never sent), prompt caching, lower effort where the evals hold, a cheaper scoring model (your call, after the eval), and Message Batches for scoring (50% off, no server-side fallback).

The **daily budget guard** ([pipeline.md](pipeline.md#spend-and-safety-limits)) uses a price table in `src/usage.ts`. Keep it in sync with the claude-api skill's model table.

## Evals

Prompt or model changes ship only with eval results. Datasets live in `evals/` and run locally via `ja eval <step>`. Each run prints an estimated cost and asks for confirmation, because evals spend real money. The claude-api skill's `build-eval` and `hillclimb` workflows are the recommended way to build and improve them.

- **Scoring (M3):** `ja eval sample` picks 40–60 real postings that pass your filters (spread across companies) into `evals/scoring/postings.json` and a `labels.yaml` for you to label apply, maybe or no ([evals/scoring/README.md](../evals/scoring/README.md)). `ja eval score [--threshold N] [--effort E] [--model M]` scores the labelled set and reports recall of "apply" at the threshold (target ≥ 80%), the share of "no" above it (target ≤ 20%), a histogram by label, a threshold sweep, and cost per item; results are written to `.local/evals/`. Use it to pick the threshold, effort and model. Result: threshold 55 on Opus 5.5 at `low` (D-034).
- **Tailoring (M6 ✅):** `ja eval tailor [--limit 10] [--from <file>] [--yes]` runs the whole tailor stage in memory against `evals/tailoring/postings.json`, or else the scoring postings you labelled `apply` (then `maybe`), with your real profile and bank, and reports per posting: ready or not, regenerated, fidelity issues, pages and cost; the run fails if any revision reaches review with a fidelity violation or over the page limit ([evals/tailoring/README.md](../evals/tailoring/README.md)). Results go to `.local/evals/tailor-<timestamp>.json` and the PDFs beside it, for your spot ratings and the `resume-fidelity-reviewer` agent. Track the edit rate in real reviews (`source: user` revisions) as the production signal.
- **Answers (M6 ✅, free):** `ja eval answers [--real]` resolves the 23 committed cases in `evals/answers/cases.yaml` (standard fields, documents, bank matches, EEO with and without a decline option, attestations, authorization, labels carrying injected instructions, free text, unknown choices) and checks category, source, value and bank entry, plus, on every case, that no EEO, attestation or authorization question was handed to the LLM ([evals/answers/README.md](../evals/answers/README.md)). The same cases run in the CLI's test suite, so CI enforces invariant 3 on them.
