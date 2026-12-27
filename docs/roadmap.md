# Roadmap

The build plan. Work through milestones in order. Each one leaves the system working and useful, so stopping at any point still leaves value. Use the `/milestone` skill to start one: it reads the listed docs, plans the work, and checks every acceptance criterion before calling the milestone done.

Tick boxes as work lands. If a task turns out wrong or unnecessary, change the plan here in the same change, and say why.

---

## M0: Foundation ✅

Repository, tooling and specification.

- [x] pnpm monorepo, Node 26, TypeScript 6 strict, ESM with `.ts` imports
- [x] ESLint (type-aware, strict), Prettier, Vitest projects, husky and lint-staged, CI, Dependabot
- [x] `packages/core`: schemas for jobs, companies, profile, preferences and answers; the application state machine; YAML config parsing
- [x] `packages/ats`: URL → ATS detection
- [x] `apps/web`: shell with routes (Review, Applications, Jobs)
- [x] `apps/infra`: `JobAgentData` and `JobAgentAuth` stacks with cdk-nag
- [x] Documentation (this folder), CLAUDE.md, agents and skills

**Your setup tasks** (not code):

- [x] `nvm use` in the repo (Node 26), `npm i -g pnpm@12` once for that Node version, then `pnpm install`
- [x] AWS: IAM Identity Center user and CLI profile (`aws configure sso`); delete any long-lived access keys
- [x] Anthropic: `ant auth login` for local work, and create an API key for the deployed pipeline (stored in M4)

---

## M1: Profile and targets ✅

**Goal:** truthful source material and a target list, validated by the schemas.
**Read first:** [documents.md](documents.md), [ats.md](ats.md) (discovery), [architecture.md](architecture.md#configuration-and-secrets)

- [x] `apps/cli` package with a `ja` binary (create with the `new-package` skill). Command framework: a light, typed one (for example `commander` or `citty`). _Built on citty, run from source with `pnpm ja` (D-015)._
- [x] `ja config validate`: parses `profile/*.yaml` and `config/companies.yaml` and prints readable zod errors (path plus message)
- [x] Use the `import-profile` skill to create `profile/profile.yaml` from your current resume; copy and edit `preferences.yaml` and `answers.yaml`
- [x] Use the `add-companies` skill to build `config/companies.yaml`: 50–150 companies on Greenhouse, Lever or Ashby, each board verified. _The full list runs well within discovery's 2-minute budget at concurrency 4._

**Acceptance**

- `pnpm ja config validate` passes on your real files.
- Every company in `companies.yaml` was verified (its API answered 200 with at least one job, or it's marked `enabled: false` with a note).
- No real personal data appears in `git status` or history.

---

## M2: Discovery (local) ✅

**Goal:** see every current relevant posting from your target companies with one command.
**Read first:** [ats.md](ats.md), [data-model.md](data-model.md#entities), [testing.md](testing.md)

- [x] `packages/ats`: a discovery client for each of Greenhouse, Lever and Ashby (raw zod schema, `fetch` with timeout, retry and backoff, normalise to `Job`)
- [x] HTML handling: unescape (Greenhouse), sanitise with an allow-list, convert to text; shared in `packages/ats/src/html.ts` _(sanitize-html + htmlparser2, D-016)_
- [x] Normalisation: locations, workplace type, employment type, compensation (Lever `salaryRange`, Ashby `compensation`, Greenhouse metadata when present), `contentHash`
- [x] Contract tests with trimmed real payloads per ATS (`__fixtures__/`), including edge cases (no location, unlisted Ashby jobs, entity-escaped content, missing compensation). _Entity-escaped content and missing compensation come from the real fixtures; no-location and unlisted postings are minimal synthetic objects in the same tests, since no live board offered one._
- [x] `discoverAll(companies, deps)`: concurrency 4, per-company error isolation, run stats (`DiscoveryRunResult` in core)
- [x] `ja discover [--company <token>] [--json]` writes `.local/discovery/<timestamp>.json` and prints counts per company and errors

**Acceptance**

- A full run over your company list finishes in under 2 minutes with no unhandled errors. Failures are per company and readable.
- Each ATS normaliser has fixture tests; normalised output always passes the `Job` schema.
- Running twice gives identical job ids and content hashes for unchanged postings.

---

## M3: Filtering and scoring (local) ✅ (eval labels and tuning need you)

**Goal:** from hundreds of postings, a short list ranked by fit, with reasons you trust.
**Read first:** [pipeline.md](pipeline.md#3-evaluate-filter-then-score), [llm.md](llm.md), [testing.md](testing.md)

- [x] `packages/pipeline`: deterministic filters, one rule per function, with reasons. Unit tests per rule, including "unknown passes".
- [x] `packages/llm`: client factory (credentials, fallbacks), step config, usage and cost accounting, and the **score** step with a structured `FitScore`. Invoke the `claude-api` skill before writing SDK code.
- [x] Deal-breaker cap and threshold policy in `packages/pipeline` (pure, tested)
- [x] `ja evaluate [--from <discovery file>] [--limit N]` prints a ranked table: score, title, company, reasons. Asks for confirmation when the estimated cost is over $1.
- [x] `evals/scoring`: 40–60 real postings with your labels (apply, maybe, no), and `ja eval score` reporting precision and recall at the threshold, the score histogram, and cost per item. _41 labelled postings (26 apply, 15 no) after pruning to the current filters._
- [x] Tune the threshold, effort and (your call) the model using the eval. Record the result in [decisions.md](decisions.md): threshold 55, Opus 5.5 at `low` (D-034).

**Acceptance**

- Every filter rule is unit-tested, and every eval posting yields a schema-valid `FitScore`.
- Agreement with your labels meets the bar you set (suggested: at least 80% of "apply" postings score above the threshold, and at most 20% of the postings above it are ones you labelled "no"). ✅ 81% and 16% at threshold 55 (D-034).
- Measured cost per scored job is recorded in [llm.md](llm.md#cost). ✅ $0.023.

---

## M4: Persistence and the cloud pipeline ✅ (deploy needs you)

**Goal:** discovery and scoring run every 6 hours in AWS without you.
**Read first:** [data-model.md](data-model.md), [pipeline.md](pipeline.md), [infrastructure.md](infrastructure.md)

- [x] `packages/store`: repositories for jobs, applications, runs, flags and counters on DynamoDB (conditional writes, pagination) and S3 helpers. `docker-compose.yml` with DynamoDB Local; integration tests (CI service container).
- [x] `ja config push/pull` with schema validation and ETag drift protection
- [x] `services/pipeline`: `discover` and `evaluate` handlers (thin wrappers), flags and budget checks, structured logging (Powertools)
- [x] `JobAgentPipeline` stack: evaluate queue and DLQ, Lambdas (Node 26, arm64), Scheduler every 6 hours, the Anthropic key secret
- [x] Add `esbuild` to `apps/infra` dev dependencies for `NodejsFunction` bundling, and allow its build script (`allowBuilds: { esbuild: true }` in `pnpm-workspace.yaml`)
- [x] `JobAgentObservability` stack: SNS topic (`ALERT_EMAIL`), DLQ, error and staleness alarms, AWS Budget, the LLM budget alarm
- [x] Closed-posting detection (two consecutive misses)
- [x] Deploy with the `/deploy` skill and run `ja config push` (done 2026-12-23)

**Acceptance**

- After deployment, scheduled runs populate DynamoDB. Repeated runs create no duplicates (verified by an integration test and in production counts).
- A forced failure lands in the DLQ and triggers the alarm email.
- When the budget is exhausted, LLM calls stop and the alert arrives (unit test plus a manual check with a tiny budget).
- cdk-nag passes; there are no `*` IAM statements without a written reason.

---

## M5: API and web app v1 (tracker) ✅ (deploy and first sign-in need you)

**Goal:** see the pipeline's work in the browser, securely.
**Read first:** [frontend-and-api.md](frontend-and-api.md), [security.md](security.md)

- [x] `packages/core/src/api.ts`: zod request and response schemas
- [x] `services/api`: Hono app, JWT-authorised routes for jobs, applications, settings and flags, presigned artifact URLs, and `promote`/`skip`/manual status endpoints
- [x] `JobAgentApi` and `JobAgentWeb` stacks (merged into one `JobAgentWeb`, D-024); Cognito managed login domain and OAuth client settings; `config.json` generation
- [x] Web: sign-in (code + PKCE), Jobs page (with reasons and Promote), Applications list and detail (timeline), Settings (flags, spend, heartbeat placeholder)
- [x] Settings: edit search preferences (titles, exclusions, seniority, locations, salary floor, scoring guidance and threshold) in the browser; `PUT /settings/preferences` validates with `SearchPreferences` and writes S3 with an ETag precondition; `ja config pull` syncs the local file. _Owner request from M1._
- [x] `ja purge <jobId>`

**Acceptance**

- Login requires TOTP (_needs you_: verify at first sign-in after deploy; the pool is configured `MFA required`, TOTP only). Unauthenticated API calls return 401 ✅ (handler tests, plus the JWT authorizer on every route in the infra test); presigned URLs are refused outside `jobs/` ✅.
- Jobs and applications show real data ✅ (page tests against the fake API with the handler's rules; _needs you_: a look at the deployed app after `ja config push` and a discovery run); Promote moves a job to `tailoring` ✅ (API and page tests).
- The CSP and security headers are present ✅ (checked in an infra test).

---

## M6: Tailoring, documents and the review queue ✅ (tailoring eval and assisted-mode applications need you)

**Goal:** high-quality, truthful, ready-to-send applications appear in a review queue.
**Read first:** [documents.md](documents.md), [llm.md](llm.md#steps), [pipeline.md](pipeline.md#4-tailor), [frontend-and-api.md](frontend-and-api.md#review-detail-layout)

- [x] `packages/core`: `TailoredResume`, `FormQuestions`, `Answer` per question, `DocumentRevision`, `OpenQuestion`
- [x] Greenhouse questions fetch (`?questions=true`) and normalisation to `FormQuestions`
- [x] LLM steps: tailor-resume, verify-fidelity (judge), cover-letter, answer-questions (free text only)
- [x] Deterministic fidelity checks and answer resolution order (bank, EEO, attestations), exhaustively unit-tested
- [x] `packages/documents`: Typst templates, `render()`, text-extraction tests; Typst as a Lambda layer on the tailor and api functions (D-025, instead of a render container image)
- [x] Tailor queue and handler; revisions; OpenQuestion flow; the daily digest email
- [x] Web: Review queue and detail (PDF preview, line sources, editable cover letter and answers, shortcuts), Questions page
- [x] `evals/tailoring` and `evals/answers` (`ja eval tailor`, `ja eval answers`)
- [x] **Assisted mode (autonomy level 0):** a "Copy packet" view with each answer copyable and the resume downloadable, so you can apply by hand before the runner exists ("I applied by hand" records `submitted`, D-027)

**Acceptance**

- The tailoring eval has zero fidelity violations reaching review (_needs you_: `pnpm ja eval tailor`, see [owner-todo.md](owner-todo.md)), and EEO, attestation and authorization questions never come from the LLM ✅ (resolver tests and `ja eval answers`, 23 cases).
- Rendered PDFs pass the text-extraction test and meet the page limit ✅ (`packages/documents` tests; `runTailor` records `resumePages` and fails the revision over the limit).
- Approve, edit, regenerate and skip work end to end ✅ (API handler and web page tests). Edits create revisions with `source: user` ✅.
- You've applied to at least 5 jobs in assisted mode, and the edit rate is being recorded (_needs you_, after deploy: [owner-todo.md](owner-todo.md)).

---

## M7: Greenhouse runner (local)

**Goal:** approved Greenhouse applications are submitted for you, safely.
**Read first:** [runner.md](runner.md), [ats.md](ats.md#greenhouse), [data-model.md](data-model.md#idempotency-and-concurrency)

- [x] API: the claim transaction (flags, caps, lease), heartbeat, result, artifact upload URLs, the runner authorizer, the sweeper Lambda; one server-side "applied by hand" action replacing the web app's approve-then-submitted pair (D-027), so a half-done one can never be claimed (D-029)
- [x] `services/runner`: commands (`login`, `run`, `dry-run`, `inspect`, `status`, `install`), Keychain token, persistent Chrome context, notifications
- [x] Greenhouse adapter (`open`, `inspect`, `fill`, `submit`) and outcome classification
- [x] The dry-run network block; snapshot-vs-reviewed comparison; challenge handoff; verification code handling (manual until M8)
- [x] Fixture forms and Playwright tests (`*.e2e.ts`), plus a CI job
- [x] Web: attempt timeline with screenshots; runner heartbeat on Settings
- [x] Screenshot and trace lifecycle rule (180 days)

**Acceptance** (safety tests ✅ in `services/runner/src/run.test.ts`, `packages/pipeline/src/runner/*.test.ts` and the API tests; the live dry-runs and first submissions are yours: [owner-todo.md](owner-todo.md#6-runner-m7))

- Dry-runs on 10 live Greenhouse postings fill every planned field correctly (checked against screenshots) with **no** submission (network block verified).
- Your first 5 real submissions succeed with you watching, and each produces before and after screenshots and `submitted`.
- Safety tests pass: no submit without a lease; a crash after clicking submit leads to `needs_attention`, never a retry; a form changed since review leads to `form_changed`; the kill switch stops claims.

---

## M8: Email ingestion

**Goal:** the tracker updates itself from your inbox.
**Read first:** [email.md](email.md)

- [x] Decide the email route (open question Q1) and record it in [decisions.md](decisions.md): SES forwarding to a subdomain you own (D-032)
- [x] `JobAgentInbox` stack (SES receiving), the `inbox` handler: parse, classify (rules first), match, act
- [x] Verification code relay to the runner (`/runner/:jobId/verification-code`)
- [x] Web: per-application email timeline; unmatched email list with "link to application"

**Acceptance** (fixture and relay tests ✅ in `packages/pipeline/src/inbox/*.test.ts`, `services/inbox/src/handler.test.ts` and `services/runner/src/code-relay.test.ts`; the live emails are yours: [owner-todo.md](owner-todo.md#7-email-m8))

- Confirmation, rejection and interview emails from real submissions update statuses correctly. The classifier rules have fixture tests (with sanitised emails).
- In a test, a verification code reaches the runner within 60 seconds of the email arriving.

---

## M9: Lever and Ashby

**Goal:** the same hands-off flow for the other two ATSes.
**Read first:** [ats.md](ats.md#application-forms-for-the-runner), [runner.md](runner.md)

- [ ] Lever: parse questions from the apply page's card JSON at tailoring time; Lever adapter; hCaptcha handoff path tested
- [ ] Ashby: research spike with the `ats-researcher` agent; document the findings in [ats.md](ats.md#ashby); questions source; Ashby adapter
- [ ] Fixtures and Playwright tests for both

**Acceptance:** the same bar as M7 for each ATS (10 clean dry-runs, 5 watched submissions, safety tests).

---

## M10: Autonomy level 2 and hardening

**Goal:** high-confidence applications go out without review, within caps, and you can see exactly what happened.
**Read first:** [product.md](product.md#autonomy-levels), [pipeline.md](pipeline.md#auto-approval-policy-autonomy-level-2)

- [ ] Auto-approval policy (pure function, exhaustive tests) and per-ATS success-rate tracking
- [ ] A daily digest that includes auto-submitted applications, with links
- [ ] Dashboard page: funnel, edit rate, success rate per ATS and spend, and a weekly summary email. (The home dashboard with totals, progress per application, reply rate and time, quiet applications and weekly volume exists since 2026-12-24.)
- [ ] Runbook drills: kill switch, DLQ re-drive, restore from PITR
- [ ] Decide on a cloud runner (open question Q3) with the M7–M9 data

**Acceptance**

- The policy only approves applications meeting every condition (tests cover each condition failing on its own).
- Caps and the kill switch hold under concurrent claims (integration test).
- You've run a week at level 2 with no incorrect submissions.

---

## Backlog

Not scheduled; revisit after M10.

- Workday "prefill and hand off": the runner fills a Workday application in your browser and you finish the account and submit steps
- Message Batches for scoring (50% cheaper) once scoring volume justifies it
- Resume variants per role family (backend, platform, …) as starting points for tailoring
- Company enrichment (size, funding, tech stack) as scoring context
- Referral detection: flag companies where a contact could refer you
- Interview prep packets generated from the posting and your profile
