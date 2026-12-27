# Architecture

## Overview

```mermaid
flowchart LR
  subgraph AWS["AWS account (us-east-1)"]
    SCHED[EventBridge Scheduler] --> DISC[discover Lambda]
    DISC -->|new jobs| EQ[(evaluate queue)]
    EQ --> EVAL[evaluate Lambda<br/>filter + score]
    EVAL -->|score ≥ threshold| TQ[(tailor queue)]
    TQ --> TAIL[tailor Lambda<br/>resume, cover letter, answers]
    TAIL --> RENDER[render Lambda<br/>Typst container]
    API[HTTP API + api Lambda] --- DDB[(DynamoDB)]
    DISC --- DDB
    EVAL --- DDB
    TAIL --- DDB
    TAIL --- S3[(S3 artifacts)]
    API --- S3
    INBOX[inbox Lambda] --- DDB
    SES[SES inbound] --> INBOX
    CF[CloudFront + S3<br/>web app] --> API
    COG[Cognito] -.JWT.- API
    SM[Secrets Manager] -.key.- EVAL
    SM -.key.- TAIL
  end
  ATS[(Greenhouse / Lever / Ashby<br/>public job APIs)] <-->|poll| DISC
  CLAUDE[(Claude API)] <--> EVAL
  CLAUDE <--> TAIL
  YOU((You)) --> CF
  subgraph MAC["Your Mac"]
    RUNNER[runner daemon<br/>Playwright + Chrome]
  end
  RUNNER <-->|runner token| API
  RUNNER -->|fills and submits| FORMS[(Hosted application forms)]
  MAIL[(Your inbox)] -->|forwarding filter| SES
```

Everything that decides runs in AWS. The only component on your machine is the **runner**, which fills and submits forms from a real browser. Why the runner is local is explained [below](#why-the-runner-runs-on-your-mac).

## Components

| Component         | Path                 | Runtime                   | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                             | Milestone          |
| ----------------- | -------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| core              | `packages/core`      | any (browser too)         | Zod schemas, ids, state machine, config parsing. No I/O.                                                                                                                                                                                                                                                                                                                                                                   | M0 ✅              |
| ats               | `packages/ats`       | Node                      | URL detection ✅, discovery clients ✅ (Greenhouse, Lever, Ashby), raw-payload schemas, normalisation to `Job`, `discoverAll`                                                                                                                                                                                                                                                                                              | M0 ✅ / M2 ✅      |
| pipeline          | `packages/pipeline`  | Node                      | Pure stage logic: filters ✅, score policy ✅, evaluate orchestration ✅, user actions (promote, skip, manual status) ✅, tailor orchestration with the fidelity checks, answer resolution and auto-approval policy ✅, review actions ✅, runner claim, lease, results, sweep, fill plan and applied-by-hand ✅, inbox classify, match, act, link/dismiss and the verification-code lookup ✅. Dependencies are injected. | M3–M8 ✅           |
| llm               | `packages/llm`       | Node                      | Claude client and structured caller ✅, step config and price table ✅, score ✅, tailor-resume, verify-fidelity, cover-letter and answer-questions steps ✅, classify-email ✅                                                                                                                                                                                                                                            | M3–M8 ✅           |
| store             | `packages/store`     | Node                      | `Store` interface; DynamoDB repositories ✅ (jobs, applications, evaluations, runs, flags, counters, revisions, form questions, open questions, attempts, inbox events, verification codes, runner state, the claim transaction: conditional writes, pagination, batch reads, purge), S3 object store ✅, config loader ✅, in-memory store for tests ✅                                                                   | M4–M8 ✅           |
| documents         | `packages/documents` | Node + Typst binary       | Typst templates and the render function: tailored JSON → PDF with page count ✅; the pinned release and binary lookup ✅; sample documents                                                                                                                                                                                                                                                                                 | M6 ✅              |
| cli               | `apps/cli`           | Node (local)              | `ja` command (citty, run from source with `pnpm ja`): config validate/push/pull ✅, discover ✅, evaluate ✅, eval sample/score/answers/tailor ✅, tailor ✅, render ✅, purge ✅                                                                                                                                                                                                                                          | M1–M6 ✅           |
| pipeline handlers | `services/pipeline`  | Lambda                    | Thin handlers with Powertools logging and metrics: discover ✅, evaluate ✅, tailor ✅, digest ✅, sweeper ✅                                                                                                                                                                                                                                                                                                              | M4–M7 ✅           |
| api               | `services/api`       | Lambda                    | HTTP API for the web app (Hono 5 on `@hono/aws-lambda`): jobs, applications, promote/skip/manual status, presigned artifact URLs, settings, flags, preferences ✅; approve, regenerate, edits, revisions, profile, questions ✅; applied-by-hand, runner routes and the runner token authorizer ✅; inbox list, link, dismiss and the verification-code route ✅                                                           | M5–M8 ✅           |
| inbox             | `services/inbox`     | Lambda                    | The SES-invoked handler: gate (spam, virus, your forwarder), parse (mailparser, text only), then `processInboundEmail`: classify, match, update applications, store verification codes, alert on interviews ✅                                                                                                                                                                                                             | M8 ✅              |
| runner            | `services/runner`    | Node on your Mac          | `ja-runner`: claims approved applications, drives Playwright adapters (Greenhouse ✅), hands challenges to you, reports results with screenshots; dry-run, inspect, launchd install ✅                                                                                                                                                                                                                                     | M7 ✅ (Greenhouse) |
| web               | `apps/web`           | Browser (S3 + CloudFront) | Sign-in, jobs, applications list and detail, settings with the preferences form ✅; review queue and detail with the copy packet, questions ✅; runner attempts with screenshots, runner heartbeat on Settings ✅; email timeline and Inbox page ✅                                                                                                                                                                        | M5–M8 ✅           |
| infra             | `apps/infra`         | CDK                       | All AWS resources; cdk-nag enforced. Data, auth, pipeline (with the tailor queue and the Typst layer), web (API + SPA + OAuth client + runner authorizer) and observability (with the digest) stacks ✅, the sweeper and runner alarms ✅, inbox (SES receiving, optional) ✅                                                                                                                                              | M0–M8 ✅           |

### Dependency rules

```
core  ←  ats, llm, documents, store  ←  pipeline  ←  services/*, apps/cli
core  ←  apps/web (types and API schemas only)
```

- `packages/*` never import from `services/*` or `apps/*`.
- `packages/core` has no runtime-specific dependencies (enforced by ESLint: no `node:` imports in `packages/core/src`).
- Playwright is a dependency of `services/runner` **only**. Apply adapters live there, not in `packages/ats`, so Lambdas never bundle a browser driver.
- Business logic lives in `packages/*` as functions with injected dependencies (repositories, LLM client, clock, storage). Lambda handlers and CLI commands are thin adapters around them. The same stage code therefore runs locally (CLI against DynamoDB Local) and in AWS.

## Main flows

### Discovery to review

```mermaid
sequenceDiagram
  participant S as Scheduler
  participant D as discover
  participant A as ATS APIs
  participant DB as DynamoDB
  participant E as evaluate
  participant T as tailor
  participant C as Claude API
  S->>D: every 6h
  D->>A: list jobs (each enabled company)
  D->>DB: upsert jobs; create Application(discovered) if new
  D->>E: enqueue new job ids
  E->>DB: deterministic filters → filtered_out, or
  E->>C: score (structured output)
  E->>DB: scored → below_threshold, or tailoring
  E->>T: enqueue
  T->>A: fetch form questions (Greenhouse API)
  T->>C: tailor resume, verify fidelity, cover letter, answers
  T->>DB: document revision + answers → ready_for_review
  Note over T: render Lambda produces PDFs into S3
```

### Approval to submission

```mermaid
sequenceDiagram
  participant U as You (web app)
  participant API as api
  participant DB as DynamoDB
  participant R as runner (Mac)
  participant F as Application form
  U->>API: approve(jobId, revision)
  API->>DB: ready_for_review → approved
  R->>API: claim (every 15 minutes while awake, launchd)
  API->>DB: check kill switch + caps; approved → submitting with lease
  API-->>R: application packet (fields, answers, presigned document URLs)
  R->>F: open, inspect, compare with reviewed questions, fill
  R->>API: upload pre-submit screenshot (presigned PUT)
  R->>API: heartbeat: lease still held, submissions still on?
  R->>F: submit, wait for confirmation, error or challenge
  R->>API: result (submitted | needs_attention + reason) + screenshots
  API->>DB: submitting → submitted / needs_attention / closed
```

Every 15 minutes the sweeper moves a `submitting` application whose lease ran out without a result to `needs_attention: lease_expired`, never back to `approved`.

### Email to status

Your inbox forwards job-related mail to SES (a subdomain you own, D-032). SES scans it, stores the raw message under `inbox/raw/` and invokes the `inbox` Lambda, which refuses anything not relayed by your mailbox, then classifies each message (confirmation, verification code, rejection, interview request, other: rules first, the model only for what no rule claims), matches it to an application, and records an event. Only a rules-classified email matched by job link or by company and title changes a status (`submitted → rejected/interviewing`, `interviewing → rejected`); anything else is a suggestion you apply. Verification codes are held for 15 minutes for the runner, which polls `GET /runner/:jobId/verification-code` while the form asks for one. Details: [email.md](email.md).

## Why the runner runs on your Mac

_Verified 2026-12-15:_ Lever application pages embed hCaptcha, and Greenhouse job pages load reCAPTCHA and Cloudflare Turnstile. These systems score how trustworthy a submission looks, and datacenter IP addresses (AWS, including Fargate and Lambda) with headless browsers score poorly. A runner on your own machine, driving real Google Chrome at human pace from your home connection, looks like you applying, which is what it is. When a challenge does appear, you're right there to complete it.

Costs of local-first: submissions only happen while your Mac is awake, and launchd runs the runner on a schedule. Throughput isn't the bottleneck (the caps are a few submissions a day), so this is fine. The runner is written so that the same code could later run in a cloud container. Whether to add a cloud runner is an open question, decided with data after M7 ([decisions.md](decisions.md)).

We deliberately do **not** use stealth plugins, fingerprint spoofing, residential proxies or captcha-solving services. See [security.md](security.md#terms-of-service-and-ethics).

## Repo layout

```
apps/
  web/            React + Vite + Tailwind: tracker, settings, review queue, inbox (M5–M8 ✅)
  infra/          AWS CDK app: data, auth, pipeline, web, observability, inbox (M0–M8 ✅)
  cli/            local `ja` command                                   (M1–M6 ✅)
packages/
  core/           contracts: schemas, ids, state machine, API shapes   (M0–M8 ✅)
  ats/            URL detection and discovery clients                  (M2 ✅)
  pipeline/       stage logic: filters, evaluate, tailor, review, actions, runner, inbox (M3–M8 ✅)
  llm/            Claude calls and prompts: score, tailoring, classify-email (M3–M8 ✅)
  store/          DynamoDB + S3 access, config loader                  (M4–M8 ✅)
  documents/      Typst templates and rendering                        (M6 ✅)
services/
  pipeline/       Lambda handlers: discover, evaluate, tailor, digest, sweeper (M4–M7 ✅)
  api/            HTTP API Lambda (Hono), runner authorizer            (M5–M7 ✅)
  runner/         local submission runner `ja-runner` (Playwright)     (M7 ✅)
  inbox/          inbound email Lambda                                 (M8 ✅)
config/companies.yaml   target companies (committed)
profile/                your profile, preferences, answers (gitignored except examples)
docs/                   this specification
evals/                  LLM eval datasets and runners                  (M3 ✅)
```

Create packages with the `new-package` skill so tooling (tsconfig, Vitest project, ESLint, scripts) stays consistent.

## Configuration and secrets

| What                                                 | Where it's edited                                                                                    | Where the cloud reads it                                                      |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Profile, preferences, answers                        | `profile/*.yaml` locally (gitignored)                                                                | S3 `config/*.yaml`, uploaded by `ja config push` after schema validation      |
| Target companies                                     | `config/companies.yaml` (committed)                                                                  | S3 `config/companies.yaml`, via the same push                                 |
| Answers learned in the web app                       | Web app                                                                                              | S3 `config/answers.yaml` (conditional write); `ja config pull` brings it back |
| Search preferences edited in the web app (M5)        | Settings page, validated by `SearchPreferences`                                                      | S3 `config/preferences.yaml` (ETag precondition); `ja config pull` syncs it   |
| Anthropic API key                                    | Secrets Manager `job-agent/anthropic-api-key`                                                        | Lambdas, read at cold start                                                   |
| Inbox domain and forwarder (M8)                      | `INBOX_DOMAIN`, `INBOX_FORWARDER` at deploy time                                                     | the inbox Lambda's environment (the forwarder), the SES identity and rule     |
| Runner token                                         | `ja-runner login`: your Mac's Keychain; its SHA-256 in Secrets Manager `job-agent/runner-token-hash` | the runner Lambda authorizer, cached 5 minutes                                |
| Kill switch, pipeline pause                          | DynamoDB `CONFIG#flags` item, toggled in the web app                                                 | api, runner claim, every pipeline stage                                       |
| Non-secret settings (table name, bucket, queue URLs) | CDK                                                                                                  | Lambda environment variables                                                  |

S3 is canonical for configuration in the cloud. `ja config push` refuses to overwrite a remote file that changed since your last pull (it compares ETags), so an answer saved in the web app is never clobbered by a stale local file.

Locally, `.env` (gitignored, template `.env.example`) holds `AWS_PROFILE`, `AWS_REGION` and, optionally, `ANTHROPIC_API_KEY`. For local Claude access, `ant auth login` works too.

## Environments

- **Local:** CLI and tests use DynamoDB Local (`docker compose up -d`; the store's integration tests run when `DYNAMODB_ENDPOINT` is set) and local files. The runner's dry-run mode fills real forms without submitting.
- **prod:** one deployed copy in your AWS account. A separate dev stage is unnecessary for one user. Stacks take an optional stage prefix if one is ever wanted.

## Observability

- Structured JSON logs (Powertools for AWS Lambda logger) with `jobId` and `stage` on every line. Never log profile content, answers, or document text.
- Metrics (embedded metric format): jobs discovered, filtered, scored, tailored, approved, submitted, failed; LLM tokens and cost by step; runner success by ATS.
- Alarms to an SNS email topic: any message in a dead-letter queue (and the inbox's failure queue), Lambda error rate, runner heartbeat missing for over 48h while approved applications wait, LLM budget at 80% and 100%, and the AWS Budget threshold.
- A daily digest email listing new applications awaiting review and anything in `needs_attention`.
