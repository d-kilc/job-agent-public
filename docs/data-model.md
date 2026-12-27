# Data model

Exact field shapes live in `packages/core/src` (zod). This document explains what the entities mean, how they're stored, and the rules that keep them consistent. Add new entities to `packages/core` first, then describe them here.

## Entities

| Entity            | Schema                                                            | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Company           | `Company` (core ✅)                                               | A target employer and its public board (`ats` + `token`). Configured in `config/companies.yaml`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Job               | `Job`, `JobRecord` (core ✅)                                      | One posting, normalised from any ATS. Identified by `JobId` = `ats:token:externalId`. The table item is a `JobRecord`: the job without its two description fields plus `missedRuns`; the full `Job` is the `posting.json` object in S3 (D-021).                                                                                                                                                                                                                                                                                                                                                      |
| Application       | `Application` (core ✅)                                           | Our work on one job: status, history, filter reasons, fit score, the revision counter (`revisions`), the pinned `approvedRevision`, pending regeneration `feedback`, the `openQuestionIds` the latest revision waits on, and the runner's `lease` (`owner`, `expiresAt`, `attemptStartedAt`) while `submitting`. Exactly one per job.                                                                                                                                                                                                                                                                |
| DocumentRevision  | `DocumentRevision` (core ✅, stored ✅)                           | One generation of tailored resume, cover letter and answers for an application: `source` (`pipeline` or `user`), `basedOn` and `edited` for user revisions, the `TailoredResume`, `CoverLetter`, `ProposedAnswer[]` (each with its `source` and `sourceIds`), the `FormQuestions.hash` they answer, the `FidelitySummary`, `resumePages`, the S3 keys (`files`), per-step `LlmStepMeta`, summed usage and the feedback it came from. Immutable; the approved revision is what gets submitted.                                                                                                        |
| FormQuestions     | `FormQuestions` (core ✅, stored ✅)                              | The questions an application form asks (from the Greenhouse API, or captured by the runner's inspect mode), normalised to `FormQuestion` (key, label, kind, options, required, `category`: standard, resume, cover_letter, eeo, authorization, attestation, custom) with a content hash.                                                                                                                                                                                                                                                                                                             |
| OpenQuestion      | `OpenQuestion` (core ✅, stored ✅)                               | A form question the answer bank can't answer and an LLM must not draft. One per normalised label, kind and options (`openQuestionId`), listing the jobs waiting on it; answered once, it becomes a bank entry (`answerId`).                                                                                                                                                                                                                                                                                                                                                                          |
| SubmissionAttempt | `SubmissionAttempt` (core ✅, stored ✅)                          | One runner attempt, created by the claim: owner, the revision submitted, `finishedAt`, `outcome` (`submitted`, `needs_attention`, `closed`), `reason` (`form_changed`, `fill_failed`, `challenge_timeout`, `verification_timeout`, `validation_errors`, `unknown_outcome`, `error`, `lease_expired`), the field keys concerned (never values), `evidence` and the S3 keys of its screenshots and trace.                                                                                                                                                                                              |
| InboxEvent        | `InboxEvent` (core ✅, stored ✅)                                 | One classified inbound email (M8): the SES message id, sender, subject and a text excerpt (≤ 2,000 characters, never HTML), the `kind` (`confirmation`, `verification_code`, `rejection`, `interview_request`, `other`), who classified it (`rules`, `llm`, `none`) and the rule, the company and title hints, the `jobId` it matched (`matchedBy`: `job_link`, `company_title`, `company`, `user`, `none`) or the equally good `candidates`, and the `action` taken (`status_changed`, `suggested`, `code_stored`, `none`). `dismissedAt` and `linkedAt` record what you did with an unmatched one. |
| VerificationCode  | `VerificationCode` (core ✅, stored ✅)                           | An emailed code for the runner (M8): the code (taken by pattern only), its message id, arrival time, ATS, company hint and matched job, if any. Expires after 15 minutes.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| DiscoveryRun      | `DiscoveryRunRecord` (core ✅, stored ✅)                         | Stats for one discovery run: `companies[]` with per-company counts, duration and a typed `error` (`not_found`, `http`, `network`, `schema`, `unknown`), plus what the stage did: `newCount`, `updatedCount`, `closedCount`, `enqueuedCount`, `pendingCount`.                                                                                                                                                                                                                                                                                                                                         |
| JobEvaluation     | `JobEvaluation` (core ✅, stored ✅)                              | One job through the evaluate stage: `filter` (every rule's verdict and the failing reasons), `fit` (`FitScore`), `policy` (`ScorePolicyResult`: effective score, capped, threshold, decision), `step` (`LlmStepMeta`: model, prompt version, usage, attempts) and `error`. `EvaluationRun` wraps a batch with totals and summed usage; locally written to `.local/evaluations/`.                                                                                                                                                                                                                     |
| RunnerState       | `RunnerState` (core ✅, stored ✅)                                | The runner's last heartbeat, last claim and version, for Settings and the stale-runner alarm.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Flags             | `Flags` (core ✅)                                                 | Global switches: `pipelineEnabled` (default on), `submissionsEnabled` (default **off** until you turn it on), `updatedAt`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Counters          | `LlmSpendDay`, `SubmissionCounter`, `CompanySubmission` (core ✅) | Daily submission count, LLM spend per day (`costUsd`, `calls`), per-company submission history.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## Application lifecycle

```mermaid
stateDiagram-v2
  [*] --> discovered
  discovered --> filtered_out
  discovered --> scored
  discovered --> needs_attention: model refused / unusable output
  discovered --> closed
  filtered_out --> tailoring: you promote
  scored --> below_threshold
  scored --> tailoring
  scored --> closed
  below_threshold --> tailoring: you promote
  below_threshold --> closed
  tailoring --> ready_for_review
  tailoring --> needs_attention
  tailoring --> closed
  ready_for_review --> approved
  ready_for_review --> skipped
  ready_for_review --> tailoring: regenerate
  ready_for_review --> closed
  approved --> submitting: runner claims
  approved --> submitted: applied by hand (assisted mode)
  approved --> skipped
  approved --> closed
  submitting --> submitted
  submitting --> needs_attention
  submitting --> closed: posting gone before filling
  needs_attention --> approved: retry
  needs_attention --> ready_for_review
  needs_attention --> tailoring: you promote
  needs_attention --> skipped
  needs_attention --> submitted: applied by hand
  needs_attention --> closed
  submitted --> interviewing
  submitted --> rejected
  submitted --> withdrawn
  interviewing --> offer
  interviewing --> rejected
  interviewing --> withdrawn
  offer --> withdrawn
```

| Status                                              | Meaning                                                                                                                                                                                                                  | Moved here by                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| `discovered`                                        | New posting seen; not evaluated yet                                                                                                                                                                                      | discover                                       |
| `filtered_out`                                      | Failed a deterministic filter; `filterReasons` says which                                                                                                                                                                | evaluate                                       |
| `scored`                                            | Has a `FitScore`; transient, immediately moves on                                                                                                                                                                        | evaluate                                       |
| `below_threshold`                                   | Score under `minScoreToTailor`                                                                                                                                                                                           | evaluate                                       |
| `tailoring`                                         | Documents and answers being generated                                                                                                                                                                                    | evaluate, or you (promote / regenerate)        |
| `ready_for_review`                                  | In the review queue                                                                                                                                                                                                      | tailor                                         |
| `approved`                                          | Cleared for submission by you (`actor: user`) or the auto policy (`actor: auto_policy`)                                                                                                                                  | api                                            |
| `submitting`                                        | A runner holds the lease and is working on it                                                                                                                                                                            | api (runner claim)                             |
| `submitted`                                         | Confirmation observed on the page, or you recorded a manual submission (from `approved` in assisted mode, D-029, or from `needs_attention`, for example by applying an email's suggestion)                               | api (runner result), you                       |
| `needs_attention`                                   | Something needs a human: a refusal or unusable output while scoring, challenge, unknown field, form changed since review, error, fidelity failure                                                                        | evaluate, tailor, api (runner result), sweeper |
| `skipped`                                           | You declined (terminal)                                                                                                                                                                                                  | you                                            |
| `closed`                                            | Posting disappeared before submission (terminal)                                                                                                                                                                         | discover, api (runner result)                  |
| `rejected` / `interviewing` / `offer` / `withdrawn` | Outcomes after submission. The inbox moves only `submitted → rejected`, `submitted → interviewing` and `interviewing → rejected`, and only for a rules-classified email matched by job link or company and title (D-032) | inbox (`actor: email`), you                    |

The table in `packages/core/src/application.ts` is the only way to change status. Always use `transition()`. Store writes must make the status change conditional on the expected current status (see [Idempotency and concurrency](#idempotency-and-concurrency)).

## DynamoDB (single table)

The table is in `apps/infra/lib/data-stack.ts`: `pk`/`sk` strings, one GSI `gsi1` (`gsi1pk`/`gsi1sk`), TTL attribute `ttl`, on-demand billing, point-in-time recovery, deletion protection.

This key design is the starting proposal. If an access pattern changes, change the design and this table together.

| Item                | pk                         | sk                         | gsi1pk                                                      | gsi1sk                | Notes                                                                                                                                                                                                        |
| ------------------- | -------------------------- | -------------------------- | ----------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Job                 | `JOB#<jobId>`              | `JOB`                      | `COMPANY#<ats>:<token>`                                     | `JOB#<firstSeenAt>`   | `JobRecord`, created by discover (conditional). Rewritten only when the content hash changed, it had misses, or `lastSeenAt` is over a day old (D-021).                                                      |
| Application         | `JOB#<jobId>`              | `APP`                      | `STATUS#<status>`                                           | `<updatedAt>#<jobId>` | One per job. GSI lists the review queue, the approved queue, and so on.                                                                                                                                      |
| Evaluation          | `JOB#<jobId>`              | `EVAL`                     | –                                                           | –                     | The `JobEvaluation`: every filter verdict, the fit score, policy and step provenance.                                                                                                                        |
| DocumentRevision    | `JOB#<jobId>`              | `DOC#<rev, zero-padded>`   | –                                                           | –                     | Append-only (put conditional on not existing). The whole `DocumentRevision`, answers included, so review needs one query; PDFs, the letter text and the full fidelity report are in S3.                      |
| FormQuestions       | `JOB#<jobId>`              | `QUESTIONS`                | –                                                           | –                     | Normalised questions plus where they came from (`api` or `inspect`) and a hash. Replaced on every tailor run.                                                                                                |
| SubmissionAttempt   | `JOB#<jobId>`              | `ATTEMPT#<startedAt>`      | –                                                           | –                     | Owner, revision, outcome, reason, field keys, evidence, artifact keys. Written just after the claim transaction; finished once, by the result or the sweeper.                                                |
| RunnerState         | `CONFIG`                   | `RUNNER`                   | –                                                           | –                     | Last heartbeat, last claim, runner version.                                                                                                                                                                  |
| OpenQuestion        | `QUESTION#<id>`            | `QUESTION`                 | `QSTATUS#<open\|answered>`                                  | `<createdAt>`         | `id` is a hash of the normalised label, kind and options. `ask` creates it or appends the job id (atomic); `answer` is conditional on `open`.                                                                |
| InboxEvent          | `EMAIL#<SES message id>`   | `EMAIL`                    | `INBOX#JOB#<jobId>`, `INBOX#unmatched` or `INBOX#dismissed` | `<receivedAt>#<id>`   | Put conditional on not existing (a redelivery is a no-op). Linking or dismissing is a put conditional on the stored `gsi1pk` (D-032). Unmatched and dismissed items carry a 90-day `ttl`; linking clears it. |
| VerificationCode    | `CODE`                     | `<receivedAt>#<messageId>` | –                                                           | –                     | TTL 15 minutes, also filtered on read (TTL deletion lags). The runner's lookup queries `sk >= <attempt start>`.                                                                                              |
| DiscoveryRun        | `RUN#<yyyy-mm-dd>`         | `<startedAt>`              | –                                                           | –                     | TTL 90 days.                                                                                                                                                                                                 |
| Flags               | `CONFIG`                   | `FLAGS`                    | –                                                           | –                     | Kill switch and pause. Read on every claim and stage invocation.                                                                                                                                             |
| Daily counters      | `COUNTER#<yyyy-mm-dd>`     | `SUBMISSIONS` / `LLM_COST` | –                                                           | –                     | Atomic `ADD` with a condition for caps. TTL 90 days.                                                                                                                                                         |
| Company submissions | `COMPANYSUB#<ats>:<token>` | `<submittedAt>#<jobId>`    | –                                                           | –                     | Query the last 30 days for the per-company cap.                                                                                                                                                              |

Access patterns this supports:

- Review queue: query `gsi1` with `gsi1pk = STATUS#ready_for_review`, newest first. Sorting by score happens client-side, because the queue is small.
- Runner claim: query `STATUS#approved`, oldest first, then a conditional update to `submitting` (below).
- Application detail: query `pk = JOB#<jobId>` returns the job, application, evaluation, revisions (in order), questions and attempts in one request; the emails are one more query, `gsi1pk = INBOX#JOB#<jobId>`. The review queue list joins each application with its latest revision (`revisions.latest`).
- Questions page: query `gsi1pk = QSTATUS#open`.
- Jobs per company: query `gsi1pk = COMPANY#<ats>:<token>`.
- Closed detection: compare the jobs returned this run with the stored jobs for the company (the same GSI query).
- Jobs page: by status, a page of the `STATUS#` index joined with the job records through a `BatchGet` (`jobs.getMany`); by company token, every discovery ATS's `COMPANY#` partition, merged newest first with an offset cursor, joined with the applications the same way.
- Inbox page: query `gsi1pk = INBOX#unmatched` (or `INBOX#dismissed`), newest first.
- Code relay: query `pk = CODE`, `sk >= <attempt start>`, newest first.
- Purge (`ja purge <jobId>`, `purgeJob` in `packages/store`): query `pk = JOB#<jobId>` for keys and delete them in batches, delete every object under `jobs/<jobId>/` and `attempts/…`, and delete the job's emails (`INBOX#JOB#<jobId>`) and their raw objects under `inbox/raw/`. A code matched to the job expires by itself within 15 minutes.

## S3 layout (artifacts bucket)

Job ids contain colons, so S3 keys use path segments: `<ats>/<token>/<externalId>`.

```
config/profile.yaml | preferences.yaml | answers.yaml | companies.yaml
jobs/<ats>/<token>/<externalId>/posting.json                   the normalised `Job` as discovered (descriptions live here, not in the table)
jobs/<ats>/<token>/<externalId>/questions.json                 raw form questions payload
jobs/<ats>/<token>/<externalId>/rev-<n>/resume.json            tailored resume (TailoredResume)
jobs/<ats>/<token>/<externalId>/rev-<n>/resume.pdf
jobs/<ats>/<token>/<externalId>/rev-<n>/cover-letter.txt | cover-letter.pdf
jobs/<ats>/<token>/<externalId>/rev-<n>/fidelity.json          full fidelity report
attempts/<ats>/<token>/<externalId>/<startedAt>/before-submit.png | after-submit.png | trace.zip   runner evidence (lifecycle: 180 days)
inbox/raw/<SES message id>                                    raw inbound emails, written by SES (lifecycle: 90 days; old versions 1 day)
```

The web app never gets bucket access. It asks the API for short-lived presigned GET URLs, and the API only signs keys under `jobs/` and `attempts/`. The runner gets presigned GET URLs for the approved revision's PDFs and presigned PUT URLs for its current attempt's three files, nothing else. Evidence sits under its own top-level `attempts/` prefix so one lifecycle rule can expire it without touching the documents (D-029); `ja purge` deletes both prefixes for a job.

## Idempotency and concurrency

Queues deliver at least once and Lambdas retry, so every write must be safe to repeat.

- **Discovery** creates jobs and applications with `attribute_not_exists(pk)` conditions. A duplicate run is a no-op except for `lastSeenAt`. A content hash change (`Job.contentHash`) is recorded (and `posting.json` replaced) but doesn't re-score an application that's already past `scored`. Every run also re-enqueues the `discovered` backlog (up to a cap), so a dropped or budget-blocked message is never lost: evaluate is idempotent, discover is the retry.
- **Stage consumers** load the application and act only if its status is the one they expect (for example evaluate only acts on `discovered`). The status write is conditional on the expected old status (`applications.save(next, expectedStatus)` in `packages/store`). If the condition fails, another worker got there first: log at info level and drop the message.
- **Revisions** are append-only: the next `rev` is `application.revisions + 1`, the revision put is conditional on the key not existing, and the application save that follows is conditional on both the expected status and the `revisions` counter it read (`applications.save(next, expectedStatus, expectedRevisions)`), so two workers or two browser tabs can't both append revision n. Regenerating never mutates an earlier revision. Approval records the revision number, and the runner submits exactly that revision.
- **Runner lease:** the claim (`applications.claim` in `packages/store`) checks the flags first (kill switch off or pipeline paused means no claim), walks `STATUS#approved` oldest first, skips applications whose ATS the runner can't drive or whose company is at its 30-day cap, and then runs one `TransactWriteItems`: the application update conditional on `status = approved` (to `submitting`, with `lease = { owner, expiresAt: now + 15 min, attemptStartedAt }`) and the conditional `ADD` on the day's submission counter (so a claim uses one of the day's submissions whatever its outcome). A lost race moves on to the next application; a full day stops. The `SubmissionAttempt` is written right after the transaction; if that write or building the packet fails, the application sits in `submitting` without an attempt until the sweeper moves it to `needs_attention`, which is safe because nothing was opened. The runner heartbeats to extend the lease. A scheduled sweeper moves `submitting` items with an expired lease to `needs_attention` with the reason `lease_expired` and finishes their attempt. They are never automatically retried, because a crash mid-submit might have submitted. A result is recorded once per attempt; one arriving after the sweeper still completes the attempt, and a late `submitted` moves the application to `submitted` (D-029).
- **Exactly-once submission:** before clicking submit, the runner re-checks with the API that it still holds the lease. After any crash or ambiguous outcome, the application goes to `needs_attention` and a human decides. Approving it again after an attempt that may have sent the form (`lease_expired`, `unknown_outcome`, a challenge or code timeout, an error after the click) needs `confirmNotSubmitted`: you checked it was not sent (D-029). No user action changes a `submitting` application. A duplicate application is worse than a missed one.
- **Caps** are enforced in the claim transaction (`TransactWriteItems`: the application update plus a conditional `ADD` on the daily counter), so concurrent claims can't exceed them.

## Retention

| Data                            | Retention                                                                                           |
| ------------------------------- | --------------------------------------------------------------------------------------------------- |
| Jobs, applications, revisions   | Indefinite (small; your history)                                                                    |
| Screenshots and traces          | 180 days (S3 lifecycle rule on `attempts/`; old versions 1 day, not 90)                             |
| Raw emails                      | 90 days (S3 lifecycle rule on `inbox/`; old versions 1 day)                                         |
| Inbox events (subject, excerpt) | Linked: as long as the application (`ja purge` removes them); unmatched or dismissed: 90 days (TTL) |
| Discovery runs, counters        | 90 days (TTL)                                                                                       |
| Verification codes              | 15 minutes (TTL)                                                                                    |
| Non-current S3 object versions  | 90 days (exists)                                                                                    |
