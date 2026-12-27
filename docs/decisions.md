# Decisions

Short records of decisions that shape the system. Add an entry when you make a decision someone might later question: the context, the decision, and the consequences. Supersede entries rather than deleting them.

## D-001: TypeScript monorepo on pnpm workspaces (2026-12-15)

One language across infra (CDK), backend, runner (Playwright) and web. Internal packages export TypeScript source (`"exports": "./src/index.ts"`), so there's no library build step. Consumers (Vite, Vitest, esbuild, Node 26's built-in type stripping) handle TypeScript directly. Relative imports use explicit `.ts` extensions, with `erasableSyntaxOnly` so every file can run under Node's type stripping (the CDK app runs as `node bin/app.ts`). No TypeScript `enum` or namespaces: use zod enums.

## D-002: TypeScript 6.0, not 7.0 (2026-12-15)

TypeScript 7 (native) is out, but typescript-eslint 8.x supports only `<6.1`. Type-aware linting is worth more than compile speed at this size. Revisit when typescript-eslint supports 7; `tsgo` could be added for typechecking only.

## D-003: Node.js 26 LTS (2026-12-15)

Latest LTS, supported by Lambda (`NODEJS_26_X`). Pinned through `.nvmrc`, `engines` and pnpm `engineStrict`.

## D-004: Discovery only through public ATS job-board APIs (2026-12-15)

Greenhouse, Lever and Ashby expose unauthenticated listing APIs intended for career pages ([ats.md](ats.md)). No scraping of job boards; no LinkedIn or Indeed.

## D-005: Deterministic Playwright adapters, not a computer-use agent, for submission (2026-12-15)

Forms on a given ATS share structure, so hand-written adapters are faster, cheaper, testable and predictable. An LLM operating the browser would be slower, costlier and harder to make safe. LLM judgment happens before review, where a human can see it.

## D-006: The submission runner runs locally first (2026-12-15)

Verified captcha and challenge scripts on Greenhouse and Lever forms, plus the poor reputation of datacenter IPs, make cloud submission unreliable. Real Chrome on your machine is both more reliable and more honest. The cost is that submissions only happen while the Mac is awake. A cloud runner is reconsidered with data (Q3).

## D-007: Serverless AWS without a VPC; SQS between stages, no Step Functions (2026-12-15)

Lambda, SQS, DynamoDB, S3, EventBridge Scheduler, API Gateway HTTP API, CloudFront and Cognito. There's nothing to patch and no NAT costs. Status in DynamoDB is the workflow state; queues provide retries and DLQs. Step Functions would add visibility but more infrastructure. Reconsider if the flows get more complex.

## D-008: Single-table DynamoDB (2026-12-15)

Access patterns are few and known ([data-model.md](data-model.md)). One table with one GSI covers them, at on-demand cost.

## D-009: Typst for PDF rendering (2026-12-15)

A single static binary, fast, deterministic, with clean text output for ATS parsing and plain-text templates. Alternatives considered: headless Chrome `page.pdf()` (heavy in Lambda) and JS PDF libraries (weaker typography and layout control).

## D-010: Default model `claude-opus-5-5`, effort tuned per step (2026-12-15)

Quality matters most in this product. Effort is the first cost lever. Moving any step to a cheaper model is your explicit decision after that step's eval, recorded here.

## D-011: Config files edited locally as YAML; S3 is canonical in the cloud; no PII in git (2026-12-15)

The profile is easiest to maintain as a reviewed file; the cloud needs a copy. `ja config push/pull` with ETag checks keeps them consistent ([architecture.md](architecture.md#configuration-and-secrets)).

## D-012: cdk-nag AwsSolutions enforced at synth and in tests (2026-12-15)

Security best practices fail the build instead of relying on review. Exceptions are acknowledged per construct with a written reason (cdk-nag v3 `Validations.of(construct).acknowledge`).

## D-013: Humans handle challenges; no evasion (2026-12-15)

No captcha solving, stealth plugins, proxies or simulated human behaviour. See [security.md](security.md#terms-of-service-and-ethics).

## D-014: pnpm 12 with a 3-day release-age window (2026-12-15)

pnpm 12 is current, and pnpm 11 removed the pnpm 10 build-script settings (`onlyBuiltDependencies` became `allowBuilds`), so the project starts on 12 rather than migrating later. `minimumReleaseAge: 4320` (3 days) means a freshly published, possibly compromised version is never resolved. Dependabot's `cooldown` uses the same 3 days; when the two disagreed, every Dependabot update failed to resolve. Dependabot also ignores TypeScript major updates (D-002) and `@types/node` major updates (D-003). Local note: pnpm 10 can't auto-switch to 11+, so install pnpm 12 for Node 26 (`npm i -g pnpm@12`).

## D-015: `ja` CLI on citty, run from source (2026-12-15)

`citty` 0.2 gives typed, declarative args and subcommands in a few kilobytes, which suits the strict type-aware lint better than commander's untyped `opts()`. The bin is `apps/cli/src/main.ts` itself: Node 26 strips types at load, so there is no build step, and `pnpm ja` works at the root because the workspace package is a root dev dependency. Commands stay thin: each wraps a pure function with injected file access (`validateConfig({ readFile })`), tested without touching the real `profile/` files. The repo root is found by walking up from the current directory to `pnpm-workspace.yaml` (`--root` or `JA_ROOT` override it).

## D-016: HTML handling with sanitize-html and htmlparser2; per-posting failure isolation (2026-12-15)

ATS descriptions are third-party HTML. `sanitize-html` (allow-list of structural and inline tags, `href` only, http/https/mailto schemes) produces the display HTML; `htmlparser2` (already its dependency) drives our own `htmlToText`, so filters and prompts see readable text with list dashes and paragraph breaks rather than a library's opinion. A hand-written sanitiser was rejected as too easy to get wrong; DOMPurify needs a DOM. Discovery validates the response envelope once and each posting separately: a posting that fails its schema or normaliser is counted as `skippedCount` for that board and the rest still flow, because one odd posting must never hide a whole company. `contentHash` covers only scoring-relevant fields (title, sorted locations, types, pay numbers, description text), so re-ordering or re-wording the pay sentence does not trigger re-evaluation.

## D-017: Location filter treats a named office city without a remote mention as an office job (2026-12-15)

The first full run showed 2,446 of 22,305 postings passing the filters, 1,676 of them with an `unknown` workplace type and a specific city (San Francisco, Bengaluru, Toronto…), because most ATS postings never state a workplace type and the original rule let `unknown` through. Scoring them would have cost about $50 a run to learn what the location string already says. The rule now treats a posting as remote when its type, a location string, or a clear phrase in the description says so; an `unknown` type with only a region or country ("United States", "Remote - US") still passes; an `unknown` type naming a place that isn't one of your cities, with nothing saying remote, fails with a reason. The pass count fell to 979. The cost of a wrong call is small: `filtered_out → tailoring` is a legal transition, so a human can promote a posting from the review UI.

## D-018: One SDK binding; steps depend on a function (2026-12-15)

`packages/llm/src/structured.ts` is the only code that touches `@anthropic-ai/sdk`: `beta.messages.parse` with the zod output format, `output_config.effort`, `cache_control` on the marked system blocks, and `fallbacks: "default"` under the `server-side-fallback-2026-07-01` beta. Steps take a `StructuredCaller` function and return `LlmStepResult<T>`, so unit tests inject a fake caller and assert on the exact request (no `thinking`, no sampling parameters, no tools) without a network. The model's schema uses plain types and the core schema enforces ranges after parsing; a failed validation gets one retry carrying the issues, then becomes an error. Refusals and `max_tokens` are errors, never scores. The price table lives in `usage.ts`; an unknown model is priced as Opus 5.5 so estimates err high.

## D-019: Spend limits locally: a preference, a ledger, a preflight (2026-12-15)

The daily LLM budget is a preference (`spend.dailyLlmBudgetUsd`, default $5) so the web UI can tune it later with the rest. Locally the CLI is the enforcer: every scoring run appends to `.local/llm-usage.jsonl`, `checkBudget` refuses a run whose estimate would pass the cap and warns past 80%, runs estimated over $1 ask for confirmation (`--yes` skips the prompt, never the cap), and a free `models.retrieve` call checks the credential and model id before anything is spent. The scoring eval skips the filters (its set was sampled from postings that passed them) and stores `Job` fixtures with the HTML dropped; postings are public, labels are the owner's.

## D-020: Budget exhaustion drops the message; discover re-enqueues the backlog (2026-12-15)

The evaluate queue retries a failing message three times and then dead-letters it, so "leave it on the queue until tomorrow" would poison the queue within minutes once the daily LLM budget is spent. Instead, when the day's `LLM_COST` counter plus one estimated call would pass `spend.dailyLlmBudgetUsd`, evaluate returns without a state change: the message is consumed, the application stays `discovered`, and `LlmBudgetUsedPercent` is published for the alarms. Every discover run enqueues the new ids first and then every application still `discovered`, newest first, up to `ENQUEUE_CAP` (2,000) per run. Evaluate is idempotent (it acts only on `discovered`, with conditional writes), so re-enqueueing is always safe, and nothing is ever lost: discover is the retry. The same mechanism covers a paused pipeline and a first run of a large board. Transient scoring failures (rate limits, overload, network) still throw, so the DLQ alarm catches a real outage; a refusal or output that is invalid after the one retry moves the application to `needs_attention` (a new `discovered → needs_attention` transition, with `needs_attention → tailoring` so you can promote from there), never back round the loop.

## D-021: The job item holds no descriptions; `posting.json` is the full job; known jobs are rarely rewritten (2026-12-15)

A normalised `Job` with its text and HTML descriptions is 10–25 KB. DynamoDB bills a write per KB of the whole item, so refreshing `lastSeenAt` on 22,000 known postings four times a day would cost tens of dollars a month, against a target of under a dollar. The table item is therefore a `JobRecord` (the job minus `descriptionText` and `descriptionHtml`, plus `missedRuns`, about 1.5 KB), the full `Job` is the `posting.json` object in S3, and discover rewrites a known item only when its content hash changed (the posting is replaced too), it had misses to reset, or `lastSeenAt` is over 24 hours old. Evaluate loads the posting from S3 when it needs the text (one GET per evaluated job). Closed detection counts misses on the item and stops counting at two, so closed jobs cost nothing after that. Reads of job lists use a projection (`JobSummary`).

## D-022: One `Store` contract, two implementations (2026-12-15)

`packages/store` exposes a `Store` interface (repositories for jobs, applications, evaluations, runs, flags and counters, plus an `ObjectStore`) with a DynamoDB + S3 implementation and an in-memory one. A single contract test suite runs against both: always against memory, and against DynamoDB Local when `DYNAMODB_ENDPOINT` is set (locally via `docker compose`, in CI as a service container). Stage and handler tests use the memory store, so they are fast and need no Docker, and the contract keeps the two from drifting. Status changes go through `transition()` and are written with `applications.save(next, expectedStatus)`, a put conditional on the stored status.

## D-023: Weak cross-stack references (2026-12-15)

`cdk.json` sets `@aws-cdk/core:defaultCrossStackReferences: "weak"`, so the pipeline and observability stacks read the data stack's table, bucket and secret through `Fn::GetStackOutput` (resolved by the CDK CLI) rather than CloudFormation exports. The gain is freedom to change the data stack without the "export in use" deadlock that makes export-based stacks hard to evolve. The loss is CloudFormation's refusal to replace an exported resource while a consumer depends on it. For one account with deletion protection and RETAIN on every stateful resource, and deploys that always go through the `/deploy` diff review (which stops on any replacement of a stateful resource), the guard is the review, not the export. Deploy order matters: `JobAgentData` first.

## D-024: One web stack for the SPA, the API and the OAuth client (2026-12-15)

The plan had `JobAgentApi` and `JobAgentWeb` as separate stacks with the OAuth client in `JobAgentAuth`. Wiring them showed a cycle: the OAuth client needs the CloudFront URL for its callback, the API's JWT authorizer needs the client id as its audience, and CloudFront needs the API endpoint for the `/api/*` origin. One `JobAgentWeb` stack holds all three (the client is a standalone `UserPoolClient` construct in this stack; `userPool.addClient` would have put it in the auth stack and recreated the cycle). The user pool and its managed-login domain stay in `JobAgentAuth`, so the stateful part is untouched and `JobAgentWeb` can still be destroyed and redeployed; doing so changes the CloudFront URL and the client id, which is fine for one user. CloudFront proxying `/api/*` on the same origin removes CORS and keeps `connect-src 'self'`. SPA routing is a CloudFront Function that rewrites extension-less paths to `/index.html`, not custom error responses, so a genuinely missing asset is still a 404. Q4 is closed: the default CloudFront domain is enough; a custom domain would add Route 53 and ACM for no functional gain.

## D-025: Typst as a Lambda layer built at synth, not a container image (2026-12-16)

The plan was a `DockerImageFunction` for rendering. A layer is simpler and cheaper: `apps/infra/lib/typst-layer.ts` downloads the release pinned in `packages/documents` (`TYPST_RELEASE`, one version and one SHA-256 for the Linux arm64 musl build), verifies the checksum, and stages the binary as a layer asset; the templates are copied into the function bundle by an esbuild hook. There is no ECR repository to pay for or scan, no Docker on the developer machine, and the same `NodejsFunction` conventions apply. The tailor function and the API function (which re-renders an edited cover letter) both carry the layer, so there is no separate render Lambda and no extra hop in the stage. `findTypst` looks in the layer path first, then `TYPST_PATH`, `.local/tools/typst` and `PATH`, so the identical rendering code runs in Lambda, in CI and locally. The production adapters for the stage (the four steps, the questions fetcher, the renderer) live in `packages/pipeline/src/tailor-defaults.ts` rather than in `services/pipeline`, so `ja tailor` and `ja eval tailor` run exactly the code the Lambda runs.

## D-026: The revision item holds the documents; a failed revision is kept (2026-12-16)

The data model had separate `DOC#` and `ANSWERS#` items. One `DocumentRevision` item now carries the structured resume, the cover letter, every answer with its source, the fidelity summary, the page count, the S3 keys and each step's provenance (model, prompt version, usage, attempts): review needs one query, an edit copies one object, and the item stays a few kilobytes because the PDFs, the letter text and the full fidelity report are in S3. When fidelity still fails after the one regeneration, the revision is written anyway and the application goes to `needs_attention` with reason `fidelity_failed`: you can read the report and the documents, then regenerate with feedback or approve after judging it yourself. A user edit appends a revision with `source: user`, `basedOn` and `edited`, never changing the generated one, and the application save that follows is conditional on the revision counter as well as the status, so two tabs can't both append the same number.

## D-027: Assisted mode records a manual submission from `approved` (2026-12-16)

_Superseded in part by D-029: the two calls are now one server-side action._

Until the runner exists (M7), you apply by hand from the Copy packet panel. "I applied by hand" first approves (so `approvedRevision` pins what you sent) and then records `submitted` with the reason `applied by hand (assisted mode)` through the manual-status endpoint, so `approved → submitted` joins the state machine with `actor: user`. Invariant 2 is untouched: `submitting` is still reachable only from `approved` under a runner lease, the manual-status endpoint still refuses `approved` and `submitting`, and the edit rate is measured the same way whether you or the runner submit. The two calls are not one transaction: if the second fails, the application is left `approved` and the page says so. That is harmless while nothing claims `approved` applications, but before the runner ships (M7) the pair must become one server-side action, or the runner would re-submit an application you already sent by hand.

## D-028: One digest Lambda in the observability stack; counts only (2026-12-16)

The daily digest publishes through the alert topic, so it needs the topic, and the observability stack's alarms need every function; putting the digest in the pipeline stack would have made the two stacks depend on each other. It therefore lives in `JobAgentObservability`, on its own EventBridge schedule (13:00 UTC by default), with read-only table access and publish rights on the topic. The email carries counts and links only (applications to review, open questions, needs attention, approved, today's spend), never document or posting content, because SNS email is not a place for personal data (invariant 5), and it is sent only when something waits for you.

## D-029: The runner's submission contract (2026-12-16)

Choices made building M7, each with a test:

- **Applied by hand is one server-side action.** `POST /applications/:jobId/applied-by-hand` runs the approve checks and writes `approved` and `submitted` (reason `applied by hand (assisted mode)`) in one save conditional on the status and revision counter, and counts the company submission. The web app makes one call. A half-done one can no longer sit in `approved` for the runner to claim, which D-027 required before the runner shipped. Since 2026-12-24 it also accepts an application that is already `approved` (approving used to hide the packet, so one sent by hand afterwards was easy to lose): that goes straight to `submitted`, conditional on it still being `approved`, so it can never overwrite a runner's claim.
- **`submitting → closed`.** When the runner opens the form and finds the posting gone (a 404 or "no longer accepting applications") before filling anything, it reports `closed`. Nothing was sent, so this is not ambiguous, and `needs_attention` would only make you close it by hand.
- **Late results are recorded.** If the sweeper already moved an application to `needs_attention: lease_expired` and the runner's result then arrives, it still completes the attempt. A late `submitted` moves the application to `submitted`, because the form was in fact sent; any other late outcome leaves it in `needs_attention`. A second result for the same attempt is a 409.
- **The kill switch at submit time is reported.** If the pre-submit heartbeat says submissions are now off, the runner stops without clicking and reports `needs_attention: error` saying nothing was clicked, so the application doesn't wait for the sweeper. A lost lease reports nothing, since another owner or the sweeper already holds the application.
- **Evidence lives under `attempts/`**, a top-level prefix (`attempts/<ats>/<token>/<externalId>/<startedAt>/`) rather than under `jobs/`, so one S3 lifecycle rule expires screenshots and traces after 180 days without touching documents; their old versions go a day later rather than after the bucket-wide 90, because they are personal data. The API signs GETs under `jobs/` and `attempts/` only; the runner gets PUT URLs for its attempt's three keys and GET URLs for the approved PDFs, valid for an hour and for the lease respectively. `ja purge` deletes both prefixes.
- **The trace is uploaded before the result**, so the attempt records its key and the web app can link it.
- **Re-approval after an unclear attempt needs your confirmation.** `attemptMayHaveSubmitted` (core) is true for `lease_expired`, `unknown_outcome`, `challenge_timeout`, `verification_timeout` and an `error` after the click. Approve then refuses (409, `attempt_may_have_submitted`) unless the request carries `confirmNotSubmitted`, which the review page sends only after you tick "I checked: it was not sent"; the history records it. Field errors, a changed form, a failed fill and an error before the click retry freely.
- **No user action moves a `submitting` application**: only the runner's result or the sweeper, so the attempt is always finished and the lease cleared.
- **Confirmation text counts only once the form is gone.** The job description shares the page with the form, so a posting that says "thank you for applying" must not turn a blocked click into `submitted` (invariant 6). The `/confirmation` URL always counts.
- **One `ja-runner run` at a time**, by a pid lock file in the state directory, because launchd and a manual run share the Chrome profile.

## D-030: Runner token behind a Lambda authorizer on the same API (2026-12-16)

The runner authenticates with a 256-bit bearer token kept in the macOS Keychain. Only its SHA-256 is stored, in Secrets Manager (`job-agent/runner-token-hash`, created as "unset", filled by the command `ja-runner login` prints; the runner has no AWS credentials). A request authorizer on `ANY /api/runner/{proxy+}` hashes the presented token and compares it in constant time, returning the runner id (the first 12 hex characters of the hash) as context. It reuses the API's Lambda integration rather than a second function, and `requireAuth` in the API checks the other half: runner paths need the authorizer's `runnerId`, every other path needs JWT claims, so neither credential opens the other's routes. The authorizer caches the secret for 5 minutes and API Gateway caches its verdict for 5 minutes: at most a few Secrets Manager calls an hour, and a rotation takes up to 10 minutes to bite, which is fine for one runner. A separate API or mTLS would add cost and moving parts for no gain.

## D-031: Greenhouse's phone country picker is derived, not reviewed (2026-12-16)

Live Greenhouse forms show a required country combobox beside the phone field that is not one of the API's questions, so review never sees it. The adapter marks it `derived`, the form comparison doesn't demand it in the plan, and the fill derives it from the phone number's dial code (longest prefix wins). `+1` is read as the United States, which is wrong for a Canadian number. The profile's phone is the only input, so a number without a known dial code fails the fill with `fill_failed` before submit rather than guessing. If this shows up in the live dry-runs, the profile can grow an explicit phone country.

## D-032: Email by SES forwarding; rules act, the model only suggests (2026-12-16)

Q1 is closed: **option A**, SES receiving on a subdomain you own (`INBOX_DOMAIN`, e.g. `in.<your domain>`; the DNS host is GoDaddy, which takes the MX and DKIM records like any other), with a filter in your mailbox forwarding job mail to `jobs@<INBOX_DOMAIN>`. No inbox credential lives in AWS, only job mail leaves your mailbox, and delivery is push (seconds), which the 60-second code relay needs. IMAP polling (an app password that can read the whole mailbox, a minute of delay) and a mail API (7-day tokens for unverified apps) lost on privacy, setup and latency. Costs: SES receiving is about $0.10 per 1,000 emails plus S3 pennies; the domain you already own.

Choices made building M8, each with a test:

- **The stack is optional.** `JobAgentInbox` is created only when `INBOX_DOMAIN` and `INBOX_FORWARDER` are set; synth warns otherwise. It is built after `JobAgentObservability` and receives the alert topic, so its two alarms (parked failures, error rate) live in it rather than in the observability stack, avoiding the cycle D-028 describes.
- **Raw mail lands in the artifacts bucket** under `inbox/raw/<SES message id>` (SES's S3 action), expires at 90 days, old versions after a day. The bucket policy statement that lets `ses.amazonaws.com` put there is owned by `JobAgentData`, always present, and scoped to this account and the named rule's ARN (`receipt-rule-set/job-agent-inbox:receipt-rule/job-agent-jobs`), rather than added by the inbox stack's S3 action: otherwise one deploy without `INBOX_DOMAIN` would strip it from a live inbox (CDK never deletes the orphaned inbox stack, so mail would keep arriving and fail to store, silently). A missing raw object throws, so the retries and then the failure queue's alarm surface a broken S3 action. The rule scans for spam and viruses and requires TLS. SES allows one active rule set per region; you activate `job-agent-inbox` once.
- **The gate:** only mail SES passed for spam and viruses, whose envelope sender is your own mailbox (`INBOX_FORWARDER`, any `+tag` allowed: Gmail forwards as `you+caf_=…@gmail.com`) and that passed SPF, is processed. DKIM alone does not count: any domain can sign its own mail, so only SPF ties the envelope to your mailbox's servers. Anyone can send to the receiving address; only your mailbox can relay with your address as the envelope sender and pass SPF. Everything else is refused, logged by message id and left to expire. _Unverified: the exact Gmail envelope; checked at the first live forward (owner-todo §7)._
- **Text only.** mailparser parses; HTML-only mail is converted with our `htmlToText`, not mailparser's converter, which uppercases headings, and Greenhouse shows its case-sensitive code in one. Attachments are dropped. The web app renders the excerpt (2,000 characters) as text.
- **Rules first, the model only suggests.** Deterministic rules (code > rejection > interview > confirmation) classify. A rejection or interview phrase counts only when it is stated, not hypothetical: one preceded in its sentence by "if", "should", "once", "will reach out" and the like ("a recruiter will reach out to schedule a call") is ignored, because confirmation boilerplate is full of them. A "confirmation code" in a thank-you note is a reference number; only a security, verification or one-time code wins over a confirmation. Only mail no rule claims that is plausibly about an application (an ATS sender, or a company match) goes to the `classify-email` step, budget-checked against the shared daily counter. A rules-classified email with a strong match (a job link, or the company and the title) may move `submitted → rejected`, `submitted → interviewing` and `interviewing → rejected` (`actor: email`, through `transition()`, conditional on the status). A model-classified email, a company-only match (the one application at that company, no title), an email you link by hand, and any email about a `needs_attention` application only _suggest_ a status (`rejected` is terminal, so a wrong automatic change could not be undone), which you apply with one click (manual-status endpoint, `actor: user`). Nothing an email says moves `submitting`, approves, or triggers an attempt (invariant 2, D-029). Codes come only from the pattern, never from the model.
- **Unmatched and dismissed emails expire** after 90 days (DynamoDB TTL), like the raw mail; linking one clears the TTL, and it then lives as long as its application.
- **Matching is conservative.** An ATS job link in the text wins; otherwise the company (and the title, to break ties) against applications in `submitting`, `submitted`, `needs_attention` or `interviewing` changed in the last 120 days. Two equally good candidates leave the email unmatched with both listed, because a wrong match could change the wrong application.
- **Emails have their own partition** (`EMAIL#<id>`), placed by `gsi1` (`INBOX#JOB#<jobId>`, `INBOX#unmatched`, `INBOX#dismissed`), so linking is one conditional update on the placement rather than a move between partitions. The application detail adds one GSI query; `ja purge` deletes a job's emails and their raw objects.
- **Codes are a single short partition** (`CODE`, sort key `<receivedAt>#<messageId>`, TTL 15 minutes, also filtered on read since TTL deletion lags). The runner's `GET /runner/:jobId/verification-code` answers only the lease holder, with the newest code received since the attempt started that is matched to this job, or unmatched with a compatible ATS and company. The runner types each new code once and still lets you type it within the 10-minute wait.

## D-033: The location filter knows countries and foreign cities (2026-12-16)

Labelling the scoring eval showed six of 50 sampled postings that a US-only search should never have scored: "Remote - France" (twice), "Madrid, Spain" (with a remote description), "Dublin", "Sydney, Melbourne" and "Bogotá, Colombia". The filter knew only region words (US, Canada, UK, EU/EMEA, APAC, LATAM, India, Australia), so any other country or city was "region unknown", which passes on purpose. That cost a scoring call each and inflated the matched count. The filter now maps about 70 countries and 100 large foreign tech cities onto those regions (plus `MEA` for the Middle East and Africa), strips accents before matching, and reads a US state code right after the city ("Dublin, CA", "Austin, TX") as the US. A city counts only when nothing else in the string placed it, and a posting that also names the US passes, so US places sharing a foreign name are safe when the posting says which. A bare "Melbourne" or "Paris" is read as the foreign city, which is what job postings almost always mean. A bare "Remote" entry next to a foreign office ("Remote; Toronto", where the description gave a US salary) leaves the region unknown, so it passes. Anything still unplaced remains "region unknown" and passes, for the score step to judge. The six postings are test cases in `packages/pipeline/src/filters/location.test.ts`.

## D-034: Scoring threshold 55 on Opus 5.5 at low effort (2026-12-16)

Q5 is closed. The owner labelled a 50-posting scoring eval (`evals/scoring`, resampled under their current filters) and ran `ja eval score` twice on Opus 5.5 at `low` effort.

- **Run 1** (50 postings: 30 apply, 20 no; $1.17, $0.023 per posting): at the default threshold of 70, recall of "apply" was 30% (target ≥ 80%) and the "no" rate 10%. The model was precise but much stricter than the owner. Only threshold 50 met both targets (80% / 20%). Reading the disagreements showed three causes:
  - the model found real location limits the owner had missed (NYC hybrid, a four-state remote list, a Mountain/Pacific time-zone limit), so those three labels became `no`;
  - it scored stretch roles low;
  - staff and principal postings were mostly "no" on years of experience.
- **Changes:**
  - a scoring guidance line saying learnable gaps in stretch roles are minor;
  - excluded title phrases for staff-level engineering titles and "principal", with seniority now `senior` only. "Member of Technical Staff" is exempt from title exclusions, because it is the ordinary engineer title at AI labs;
  - the excluded postings were pruned from the eval, since the pipeline never scores them.
- **Run 2** (41 postings: 26 apply, 15 no; $0.96, $0.023 per posting): threshold 55 gives 81% recall and a 16% "no" rate, the lowest threshold meeting both targets. 50 gives 85% / 19%; 60 drops to 62% recall.

**Decision:** `scoring.minScoreToTailor: 55`, and the score step stays on Opus 5.5 at `low` effort. Agreement meets the bar at about $0.02 per posting, so a cheaper model or another effort level isn't worth an eval now. Tailoring is paced by `spend.dailyLlmBudgetUsd`. Re-run the eval after big preference changes. The threshold is a preference, editable in Settings.

## D-035: Projects can be kept out of documents (2026-12-24)

`inDocuments: false` on a profile project hides it from the resume and cover-letter steps, and their fidelity checks reject a line that cites it. Answers still see the whole profile, so a question that asks about such work can use it.

**Why:** the owner wants resumes and letters to rest on work experience, with side projects used only when an employer asks. The flag is per project, so a future project can still be shown.

## D-036: No colons or em dashes in letters and drafted answers; the scorer sees the whole profile (2026-12-26)

Cover letters and LLM-drafted answers may not contain a colon, an em dash or a dash standing in for one. The prompt asks, a retry corrects, and a deterministic fidelity check enforces it. Code never swaps the punctuation itself: replacing a colon or dash blindly leaves broken sentences, so the model rewrites them.

Scoring now gets every profile bullet instead of the first 8 per role.

**Why:** the owner finds this punctuation reads as AI-written. The cut-off made scores report skills as missing (Python, automated testing) because the bullets that show them came later in a 13-bullet role. The extra text is a few hundred cached tokens. The threshold from D-034 was measured with the shorter profile, so re-run the scoring eval if scores look off.

---

## Open questions

| #   | Question                                               | Decide by   | Notes                                                                  |
| --- | ------------------------------------------------------ | ----------- | ---------------------------------------------------------------------- |
| Q1  | ~~Email route: SES with your domain, or IMAP polling~~ | Closed (M8) | SES forwarding to a subdomain you own (D-032)                          |
| Q2  | How to get Ashby form questions before review          | M9 spike    | Internal GraphQL endpoint vs. runner inspect mode                      |
| Q3  | Add a cloud runner?                                    | M10         | Compare challenge and failure rates from a cloud trial with local data |
| Q4  | ~~Custom domain for the web app~~                      | Closed (M5) | Default CloudFront domain (D-024)                                      |
| Q5  | ~~Scoring model and effort~~                           | Closed (M3) | Opus 5.5 at `low`, threshold 55 (D-034)                                |
