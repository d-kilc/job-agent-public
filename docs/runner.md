# Submission runner

The runner turns an **approved** application into a submitted one by filling the employer's hosted form in a real browser. It is the only component that touches application forms, and the only one that runs on your Mac ([why](architecture.md#why-the-runner-runs-on-your-mac)).

Package: `services/runner` (M7, the `ja-runner` command). Playwright (`playwright-core`, pinned) is a dependency of this package only. M7 drives Greenhouse; Lever and Ashby join in M9.

## Safety rules

These come before any feature work, and each has a test (`services/runner/src/run.test.ts`, `packages/pipeline/src/runner/*.test.ts`, the API's runner tests).

1. **Submit only under a lease.** The runner submits only an application it claimed through the API (`approved → submitting`), and asks the API immediately before clicking submit whether it still holds the lease and whether submissions are still on. A lost lease means it stops without clicking and reports nothing (the sweeper records it); the kill switch means it stops and reports `needs_attention: error` saying nothing was clicked.
2. **Execute the reviewed plan, nothing else.** The fill plan comes from the approved revision. If the live form has a required field the plan doesn't cover, a planned field is missing or changed kind, or a planned choice is no longer offered, stop with `needs_attention: form_changed`. Never improvise an answer at submit time.
3. **Once per job, ever.** Any ambiguous outcome (crash, timeout after clicking submit, unexpected page) becomes `needs_attention`, never an automatic retry. A duplicate application is worse than a missed one. The evidence of an `error` says whether submit had been clicked.
4. **Never defeat a challenge.** No captcha-solving services, stealth plugins, fingerprint spoofing, proxies, or fake human behaviour (randomised mouse paths, artificial typing jitter). When a challenge appears, a human completes it or the attempt stops ([Challenges](#challenges)).
5. **Dry-run can't submit.** In dry-run and inspect modes the submit step is never called, and as a second layer the browser context aborts every POST to the adapter's submission hosts (`blockSubmissions` in `src/browser.ts`). An end-to-end test proves the block against the fixture form.
6. **No PII in logs.** Log ids, field keys and outcomes, never values. Screenshots and traces go only to the private S3 bucket, through presigned PUT URLs scoped to the attempt.

## Commands

```
ja-runner login [webUrl]        create a runner token, store it in the Keychain, save the API URL, print the hash to store
ja-runner status                the token, the API, the flags, the queue and the last heartbeat
ja-runner run [--max 3]         heartbeat, then claim and process approved applications one at a time, then exit (launchd runs this)
ja-runner dry-run <url>         fill a live form from your local profile and answer bank, screenshot it; never submits
          [--resume <pdf>] [--out <dir>] [--headless]
ja-runner inspect <url>         print a form's fields (key, kind, required, options)
          [--save-fixture <file>] [--headless]
ja-runner install [--uninstall] install (or remove) the launchd agent
```

Run it from the repo root with `pnpm ja-runner <command>` (the root package links the runner's bin, as it does for `ja`); `ja-runner` alone in these docs means that. Node 26 runs the TypeScript directly; there is no build step.

Only one `run` works at a time (a pid lock in `<stateDir>/run.lock`; a second one exits saying so). `ja-runner install` writes `~/Library/LaunchAgents/com.job-agent.runner.plist` (`--uninstall` unloads and deletes it), which runs `ja-runner run` every 15 minutes while you're logged in, with output in `<stateDir>/logs/runner.log`. Each run sends a heartbeat; Settings in the web app shows the last one with the runner version and last claim.

`dry-run` builds the plan a real run would get from your local `profile/` files (the answer resolver and `buildFillPlan`, so sensitive answers come only from the answer bank), with the questions fetched from the Greenhouse API. Free-text questions a real run would have reviewed answers for are listed as "not in the plan". The screenshot goes to `.local/dry-runs/` (gitignored). Dry-run and inspect use a separate Chrome profile under `.local/`.

### Configuration

`~/.config/job-agent/runner.json` holds `{ apiUrl, stateDir }`, written by `login`. `stateDir` (default `~/.local/share/job-agent`) holds the runner's Chrome profile and logs. Environment overrides: `JA_API_URL`, `JA_RUNNER_CONFIG`, `JA_RUNNER_STATE_DIR`, `JA_RUNNER_TOKEN` (instead of the Keychain, for tests) and `JA_RUNNER_BROWSER=chromium` (Playwright's Chromium instead of Google Chrome, used by the e2e tests).

## Authentication

`ja-runner login` generates a runner token (256 random bits), stores it in the macOS Keychain (service `job-agent`, account `runner-token`, through `security`), and prints the command that stores its SHA-256 in Secrets Manager:

```sh
aws secretsmanager put-secret-value --secret-id job-agent/runner-token-hash --secret-string <hash>
```

The API's `/api/runner/*` routes sit behind a Lambda authorizer (`services/api/src/runner-authorizer.ts`) that hashes the presented bearer token and compares it with the stored hash in constant time. The runner id is the first 12 hex characters of the hash, so the same token always claims as the same lease owner. The authorizer caches the secret for 5 minutes and API Gateway caches its verdict for 5 minutes, so a new or rotated token takes up to 10 minutes to start (or stop) working. A failure to read the secret throws instead of denying, so API Gateway answers 500 without caching a verdict and the error-rate alarm sees it. The authorizer has a reserved concurrency of 3, bounding what junk tokens can cost. Every other route keeps the owner's JWT, and a JWT never opens a runner route (D-030).

The token can only claim, heartbeat, report results and see what its claim returns (presigned GET URLs for the approved documents, presigned PUT URLs for its attempt's evidence). Rotate it by running `login` again and storing the new hash.

## Browser

- `chromium.launchPersistentContext(<stateDir>/chrome-profile, { channel: "chrome", headless: false })`: real Google Chrome with a dedicated profile used only by the runner, never your everyday profile.
- Headed by default, so you can watch, and step in when a challenge appears.
- Standard Playwright actions (`fill`, `click`, `setInputFiles`, keyboard for comboboxes), with explicit waits for the page to settle. No artificial delays beyond that.
- One application at a time. A Playwright trace is recorded for each attempt.

## API

All under `/api/runner/`, authorised by the runner token ([Authentication](#authentication)); shapes in `packages/core/src/submission.ts`.

| Route                                      | What                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/runner/heartbeat`               | The runner is alive (`runnerVersion`); returns the status below.                                                                                                                                                                                                                                                                                                                                                 |
| `GET /api/runner/status`                   | Flags, counts of `approved` and `submitting`, today's submissions against the cap, and the runner's last heartbeat and claim.                                                                                                                                                                                                                                                                                    |
| `POST /api/runner/claim`                   | Claims the oldest claimable approved application ([data-model.md](data-model.md#idempotency-and-concurrency)). The outcome is `claimed` with the packet, or `nothing_approved`, `submissions_disabled`, `pipeline_paused` or `daily_cap_reached`. Applications whose company is at its 30-day cap, or whose ATS this runner can't drive, are passed over.                                                        |
| `POST /api/runner/:jobId/heartbeat`        | Extends the lease by 15 minutes if this runner holds it. Returns `lease: "held" \| "lost"` and `submissionsEnabled`.                                                                                                                                                                                                                                                                                             |
| `GET /api/runner/:jobId/verification-code` | M8 ✅. `{ lease, code, receivedAt }`: the newest code the inbox relayed since this attempt started that may belong to this application; only the lease holder gets one ([Challenges](#challenges)).                                                                                                                                                                                                              |
| `POST /api/runner/:jobId/result`           | The attempt's outcome, recorded once: `submitted` (with evidence), `needs_attention` (reason, field keys, evidence) or `closed`, plus which artifacts were uploaded. 409 if this runner doesn't hold the lease or the attempt already has a result. A result arriving after the sweeper expired the lease is still recorded on the attempt, and a late `submitted` moves the application to `submitted` (D-029). |

## The application packet

`POST /api/runner/claim` returns, for one claimed application (`ApplicationPacket`):

```ts
{
  jobId, ats, applyUrl, title, companyName,
  revision,                      // the approved revision, exactly what was reviewed
  attemptStartedAt, leaseExpiresAt,
  expectedQuestions: FormQuestions | null,   // what was reviewed
  plan: Array<{ fieldKey, label, kind, required, value, document: "resume" | "cover_letter" | null }>,
  documents: { resume: presignedGetUrl | null, coverLetter: presignedGetUrl | null },
  artifactUploadUrls: { beforeSubmit, afterSubmit, trace },   // presigned PUT, this attempt only
}
```

The plan is built by `buildFillPlan` (`packages/pipeline/src/runner/plan.ts`) from the approved revision's answers: one item per answered question, file fields naming the document, choice fields carrying option values.

## Adapter interface

```ts
interface ApplyAdapter {
  readonly ats: DiscoveryAts;
  /** Hosts whose POST requests the dry-run block aborts (suffix match). */
  readonly submissionHosts: readonly string[];
  canHandle(url: string): boolean;
  /** Navigate to the hosted form (from an embed URL if needed), or find the posting gone. */
  open(page: Page, applyUrl: string): Promise<"form" | "closed">;
  /** Read the live form: fields, labels, kinds, options, required flags. */
  inspect(page: Page): Promise<FormSnapshot>;
  /** Fill every field in the plan and read each value back. Never submits. */
  fill(
    page: Page,
    plan: FillPlan,
    files: LocalFiles,
    questions: FormQuestions | null,
  ): Promise<FillReport>;
  /** Click submit, then classify what happened. */
  submit(page: Page): Promise<SubmitOutcome>;
  /** Classify the page as it is now, without clicking (used while waiting for a human). */
  observe(page: Page): Promise<SubmitOutcome>;
}

type SubmitOutcome =
  | { kind: "confirmed"; evidence: string } // URL or text that proved it
  | { kind: "validation_errors"; fields: string[] } // API field keys
  | { kind: "challenge" } // captcha or interactive check visible
  | { kind: "verification_code" } // emailed code requested
  | { kind: "unknown"; url: string };
```

Adapters live in `services/runner/src/adapters/<ats>.ts` and are chosen by `adapterFor(url)`. They contain no business decisions: they translate the plan into browser actions and report what they saw. A snapshot field may be `derived`: required on the page but filled from another field's value, never a reviewed question (Greenhouse's phone country picker). Outcome classification is shared (`src/outcome.ts`): confirmation URL, then confirmation text (only once the form is gone: the posting on the same page may say "thank you for applying"), then field errors, then a code request, then a visible challenge, else unknown.

## Run sequence

`processPacket` in `src/run.ts`; `ja-runner run` repeats it until the claim returns nothing or `--max` is reached.

1. Claim; download the documents to a temp directory; open the browser and start a trace.
2. `open`, then `inspect`. Compare the snapshot with `expectedQuestions` and the plan (`compareForm`): every required, non-derived live field is planned; every planned field exists with the same kind; every planned choice is still offered. A mismatch means `needs_attention: form_changed` listing the field keys. A posting that no longer exists means `closed`.
3. `fill`, reading each value back. Any field that could not be filled or verified means `needs_attention: fill_failed`, listing the field keys.
4. Take a full-page screenshot and upload it as `beforeSubmit`.
5. Re-confirm the lease and the kill switch (safety rule 1).
6. `submit`, then handle the outcome:
   - `confirmed`: screenshot `afterSubmit`, report `submitted` with the evidence.
   - `challenge` or `verification_code`: see [Challenges](#challenges). A requested code is typed from the inbox relay when it arrives (M8), or by you in the open window.
   - `validation_errors` or `unknown`: screenshot, report `needs_attention` (`validation_errors` with the field keys, or `unknown_outcome`).
7. On any exception: screenshot if possible, then report `needs_attention: error`, saying whether submit had been clicked. Never retry automatically.
8. Every result is preceded by stopping the trace and uploading it, so the attempt records its key; then the browser closes. An aborted attempt still uploads its trace.

If the API can't be reached to report a result, the run stops claiming and logs the result; the lease expires and the sweeper moves the application to `needs_attention: lease_expired`. Check the runner log and the attempt's screenshots before re-approving: the review page asks you to confirm the form was not sent.

## Challenges

When a captcha, an interactive check or an emailed-code field is visible after submit, the runner:

1. sends a macOS notification: "Job Agent needs you: complete the check in the open Chrome window (Acme – Backend Engineer)" (for a code: "Waiting for the emailed security code…; if the inbox doesn't relay it, type it");
2. waits up to 10 minutes, checking the page every 5 seconds and extending the lease every 4 minutes. **While the form asks for an emailed code** (M8 ✅), each check also calls `GET /api/runner/:jobId/verification-code`; when the inbox has relayed a new code ([email.md](email.md)), the adapter's `enterCode` types it into the code field and submits it again (Greenhouse: `#security_code`, or an `autocomplete="one-time-code"` input; typed at once, no delays). Each code is tried once; a wrong one waits for a newer one or for you. The code is never logged. A captcha is never touched (invariant 4): only a code you were emailed for this application is entered, which is filling in a field with your own data;
3. continues with whatever the page then shows if you completed it; otherwise reports `needs_attention: challenge_timeout` (or `verification_timeout`) and closes the page.

The acceptance test for the relay (`services/runner/src/code-relay.test.ts`) runs the real wait loop, the inbox stage and the code lookup on one simulated clock: the code is typed within one poll (5 seconds) of the inbox Lambda storing it, well inside 60 seconds of the email arriving. The Greenhouse code step itself is an e2e fixture (`fixtures/greenhouse/security-code.html`); the live page is _unverified_ until a real submission asks for a code.

Track challenge frequency per ATS from the attempts. If challenges become the norm for an ATS, that ATS stays at autonomy level 1, or becomes assisted (the runner fills and you submit).

## Evidence

Each attempt is a `SubmissionAttempt` item ([data-model.md](data-model.md#entities)) with its outcome, reason, field keys, evidence (a confirmation URL or heading, or a short error description, never field values) and the keys of its artifacts under `attempts/<ats>/<token>/<externalId>/<startedAt>/`: `before-submit.png`, `after-submit.png`, `trace.zip`. They are kept 180 days. The application page in the web app lists attempts newest first, with screenshot thumbnails and a trace link (open it with `npx playwright show-trace`).

## Monitoring

The sweeper Lambda ([pipeline.md](pipeline.md#7-sweeper)) publishes every 15 minutes, and two alarms watch it ([infrastructure.md](infrastructure.md#observability)):

- `LeaseExpired`: a lease ran out without a result. Check the attempt: the form may or may not have been sent.
- `RunnerStale`: approved applications wait and no runner heartbeat has arrived for 48 hours (the Mac is off, asleep, or the agent isn't installed).

## Adapter notes

Facts about each form are in [ats.md](ats.md#application-forms-for-the-runner).

**Greenhouse (M7):** inputs use the API field name as `id` and `name` (location is `candidate-location`; reported field keys are always API keys). Selects are react-select comboboxes: open with the toggle, choose the option whose label matches the plan's value, and confirm the rendered selection. The phone country picker is required but not an API question: it is derived from the phone number's dial code (+1 is read as the United States, D-031). Resume and cover letter use the file inputs. Location is an autocomplete: type, choose the first suggestion that matches the plan's value. Success is the `/confirmation` URL or a thank-you message.

**Lever (M9):** core fields by `name`; custom cards from `cards[<uuid>][baseTemplate]` JSON; card fields named `cards[<uuid>][field<N>]` (text, textarea, radio, checkbox, dropdown). Expect hCaptcha on submit.

**Ashby (M9):** after the research spike, documented in [ats.md](ats.md#ashby).

## Testing

- **Unit** (`pnpm test`): fill plan building, snapshot comparison (`form_changed` logic), outcome classification from page states, the dry-run block's request matching, the launchd plist, and the safety rules with a scripted adapter, API and browser (`run.test.ts`): no submit when the lease is lost or the kill switch is off, an exception after clicking submit becomes `needs_attention: error`, never a retry, and every exit reports exactly once.
- **Fixture forms** (`pnpm --filter @job-agent/runner test:e2e`): `fixtures/greenhouse/application.html` is a fictional, sanitised copy of a hosted form (comboboxes, location autocomplete, file inputs, field errors, a submit that POSTs then navigates to the confirmation). `src/*.e2e.ts` serve it locally and drive it with Playwright's Chromium: inspect, fill, submit to a confirmation; field errors; a missing posting; and the dry-run block aborting the POST. Excluded from `pnpm test`; CI runs them in a separate job that installs Chromium. `ja-runner inspect <url> --save-fixture <file>` saves a sanitised copy of a real form (scripts, iframes and CSRF tokens removed; the page is saved before anything is filled) to start a new fixture from; review it for anything personal before committing.
- **Live dry-runs:** before an adapter goes live, run it on at least 10 real postings and check the screenshots. Nothing is submitted.
- **First real submissions:** the first 5 per ATS happen with you watching.

## Later: a cloud runner

The runner keeps browser and environment concerns behind one module (`src/browser.ts`) so the same code can run headless in a container (Fargate) if that ever proves reliable. Decide with data after M7: if challenge and failure rates in a cloud trial match the local runner's, a cloud runner removes the "Mac must be awake" constraint. Until then, local only.
