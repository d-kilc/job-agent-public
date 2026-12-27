# Product

## Problem

Applying for jobs is repetitive and slow: finding relevant postings across company career pages, tailoring a resume for each, writing a cover letter, then retyping the same answers into every application form. The quality that gets interviews (a relevant resume, a specific cover letter, accurate answers) is exactly what suffers when applying at volume.

## Goal

A personal agent that finds relevant postings, prepares a high-quality, truthful application for each, and submits it. You spend about a minute reviewing each application, and once trust is earned, little or no time at all.

**As hands-off as possible, while results stay good.** When those two conflict, results win: a small number of strong applications beats a flood of generic ones.

## Users

Exactly one: you. There is no multi-tenancy, sign-up or sharing. That simplifies auth, data modelling and UX, so don't build for hypothetical other users.

## Principles

1. **Truthful.** Generated documents only select, order and rephrase facts from your master profile. Nothing is invented. Every resume line cites the profile bullet it came from (see [documents.md](documents.md)).
2. **You stay in control.** Nothing is submitted without approval. Approval comes from you or, at a higher autonomy level, from an explicit policy you configured. Autonomy is earned with measured results.
3. **Quality over volume.** Hard caps on submissions per day and per company. Scoring and filtering exist to say no.
4. **Respect the sites you use.** Public APIs where they exist. No captcha solving, no stealth or fingerprint evasion, polite request rates. When a site challenges the automation, a human takes over (see [security.md](security.md)).
5. **Private by default.** Personal data never enters git, logs stay free of PII, and only the minimum leaves your AWS account (prompts to the Claude API, and applications to employers).
6. **Boring and cheap to run.** Serverless AWS, few moving parts, everything observable. It should run for months without attention.

## Scope

**In scope (v1)**

- Discovery from the public job-board APIs of **Greenhouse, Lever and Ashby** for a curated list of companies.
- Deterministic filtering plus LLM fit scoring against your profile and preferences.
- Per-job tailored resume (PDF), cover letter when the form takes one, and drafted answers to the form's questions.
- A web app with a review queue (approve, edit, skip, regenerate) and an application tracker.
- Automated submission for **Greenhouse first**, then Lever and Ashby, run by a local runner on your Mac (see [runner.md](runner.md)).
- Inbound email processing: confirmations, verification codes, rejections and interview requests update the tracker.
- Autonomy level 2: auto-approval for high-confidence applications, behind caps and a kill switch.

**Out of scope (v1)**

- LinkedIn, Indeed and other job boards: their terms prohibit automation, and accounts get banned.
- Workday, iCIMS, Taleo and SuccessFactors submission: a separate account for every employer, multi-step wizards, heavy anti-automation. A later "prefill and hand off" mode is a candidate (see [roadmap.md](roadmap.md) backlog).
- Captcha solving, proxies or any technique to evade bot detection.
- Recruiter outreach, messaging, interview scheduling.
- Multi-user anything.

## User stories

| #   | As the user, I want to…                                                                    | So that…                                                 |
| --- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| U1  | keep my master resume, preferences and standard answers in version-able files              | every generated document comes from one truthful source  |
| U2  | list target companies and have their boards polled automatically                           | new relevant postings appear without me searching        |
| U3  | see why a job was filtered out or scored low, and promote it anyway                        | I can trust and correct the filter                       |
| U4  | review a ready-to-send application on one screen (job, fit, resume, cover letter, answers) | approving takes under a minute                           |
| U5  | edit any generated text or answer before approving, or regenerate with feedback            | I'm never stuck with something I wouldn't send           |
| U6  | answer a new question once and never be asked again                                        | the answer bank grows and reviews get faster             |
| U7  | have approved applications submitted for me, with a screenshot as proof                    | I don't retype forms                                     |
| U8  | be told when something needs me (challenge, unknown field, failure)                        | nothing silently stalls                                  |
| U9  | see every application's status, updated from emails                                        | the tracker reflects reality                             |
| U10 | let high-confidence applications go out without review, within caps                        | the system becomes truly hands-off once it has earned it |
| U11 | pause everything with one switch                                                           | I'm always in control                                    |

## Autonomy levels

| Level | Name                        | Behaviour                                                                                                                               | Enter when                                                                                                                 |
| ----- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 0     | Assisted                    | System prepares applications; you submit by hand (open the form, copy answers)                                                          | Before the runner exists (M6 ✅: the Copy packet panel)                                                                    |
| 1     | Review all                  | Runner submits only what you approve                                                                                                    | Runner works (M7)                                                                                                          |
| 2     | Auto-submit high confidence | Policy approves applications that meet every condition in [pipeline.md](pipeline.md#auto-approval-policy-autonomy-level-2), within caps | After at least 30 reviewed submissions, with edits needed on under 10% and runner success of at least 95% over the last 20 |

Levels are set in `profile/preferences.yaml` (`autonomy.mode`). Level 2 never applies to an ATS whose adapter hasn't met the success bar on its own.

## Success metrics

Tracked on the dashboard (M10) and in weekly reports.

- **Human time per application:** median review time under 60 seconds.
- **Edit rate:** share of reviewed applications where you changed generated content. Under 10% means generation is good enough for autonomy.
- **Scoring precision:** share of tailored applications you approve. Low precision wastes review time and LLM spend.
- **Submission success rate** per ATS: submitted and confirmed, divided by attempts.
- **Outcome rate:** interviews divided by submissions, compared with your baseline. The home dashboard already shows interviews out of applications sent, and the reply rate; the baseline comparison is M10.
- **Cost per submitted application** (LLM plus AWS), within the budget in [llm.md](llm.md#cost).

## Guardrails enforced in code

These are invariants, not guidelines. Each one has tests.

1. A status can only change through the transition table in `packages/core/src/application.ts`. `submitting` is reachable only from `approved`.
2. A runner may submit only while it holds the lease on an `approved → submitting` application, and only once per job, ever.
3. Daily and per-company caps, the LLM budget and the global kill switch are enforced server-side, not by the runner's good behaviour.
4. Every tailored resume line cites existing profile bullet ids and passes the fidelity checks before it can reach review.
5. EEO, legal attestation and work-authorization answers come only from your answer bank, never from an LLM.
6. When a challenge (captcha, verification step) appears, the runner hands off to a human or stops. It never tries to defeat it.
7. Real profile files and other PII never enter git or logs.
