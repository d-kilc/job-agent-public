# Owner to-do

The steps only you can do, collected from the milestone hand-overs. Each is batched here so milestones can keep landing without them; tick them as you go and the agent will update the matching roadmap boxes. Every command runs from the repo root after `nvm use`.

## 1. One-time setup (M0)

- [ ] `nvm use` (Node 26), `npm i -g pnpm@12` once for that Node version, then `pnpm install`
- [ ] AWS: an IAM Identity Center user and a CLI profile (`aws configure sso`); delete any long-lived access keys
- [ ] Anthropic: `ant auth login` for local work, and create an API key for the deployed pipeline (stored in step 3)
- [ ] Typst on this Mac for `ja render` and `ja eval tailor` (`brew install typst`, or set `TYPST_PATH`); the pinned version is in `packages/documents/src/typst.ts`

## 2. Scoring eval (M3, spends a few dollars)

- [ ] Label the 50 sampled postings in `evals/scoring` (apply, maybe, no)
- [ ] `pnpm ja eval score` and read the agreement report; tune the threshold, effort and model if needed, then record the result in [decisions.md](decisions.md)

## 3. First deploy (M4–M6)

Order matters; `/deploy` shows the diff and asks before each step.

- [ ] Lambda concurrency quota raised from the new-account 10 to 1000. When approved, restore the runner authorizer's reserved concurrency of 3 and redeploy `JobAgentWeb`
- [ ] `pnpm build`, then `/deploy` (all stacks; the CLI orders Data and Auth → Pipeline → Web → Observability)
- [ ] Confirm the SNS subscription email, or no alarm or digest ever arrives (expect one `DiscoveryStale` alarm before the first scheduled run)
- [ ] Put the Anthropic key in the secret: `aws secretsmanager put-secret-value --secret-id job-agent/anthropic-api-key --secret-string '<key>'` (evaluate and tailor refuse to run until this is done)
- [ ] Create your Cognito user: `aws cognito-idp admin-create-user --user-pool-id <id> --username <your email>`
- [ ] `pnpm ja config push` (profile, preferences, answers, companies; the Questions page needs `config/answers.yaml` in the bucket)
- [ ] Open the `WebUrl` output, set the new password and TOTP at first sign-in, and check that the API refuses unauthenticated calls (M5 acceptance)
- [ ] After the first scheduled run (or `pnpm ja discover` locally): Jobs and Applications show real data; Promote moves a job to `tailoring` (M5 acceptance)
- [ ] Confirm the PDF preview loads under the CSP on a review detail page, and that one tailor run resolved Typst from the layer (the `tailor` log group shows no `TypstNotFound`)

## 4. Tailoring eval (M6, spends money)

- [ ] `pnpm ja eval tailor --limit 10` (roughly $0.50–1.00 per posting; it shows the estimate and asks first). It must report `PASS`: zero fidelity violations reaching review and no PDF over the page limit
- [ ] Check the per-step durations in the report against the 5-minute request timeout for the tailoring steps; if any step gets close, tell the agent (streaming is the planned fix)
- [ ] Review the PDFs and fidelity reports in `.local/evals/tailor-<stamp>/`; anything untruthful is a bug, report it

## 5. Assisted mode (M6 acceptance)

- [ ] Apply to at least 5 jobs from the review queue with **Apply by hand**, then press **I applied: mark as submitted** for each
- [ ] Edit at least one cover letter or answer before approving, and check the Revisions list shows a `source: user` revision
- [ ] Tell the agent how the packet and the review flow felt; that feedback shapes the M7 runner

## 6. Runner (M7)

Live dry-runs are free and can't submit. The real submissions are the M7 acceptance and need submissions switched on.

- [ ] Redeploy with `/deploy` (adds the runner token secret, the runner authorizer, the sweeper, two alarms and the 180-day `attempts/` lifecycle rule)
- [ ] Install Google Chrome if it isn't there (the runner drives real Chrome with its own profile)
- [ ] `pnpm ja-runner login <WebUrl>`, then run the `aws secretsmanager put-secret-value --secret-id job-agent/runner-token-hash ...` command it prints
- [ ] `pnpm ja-runner status` shows the API reachable, the flags and the queue (a 401 or 403 means the hash isn't stored yet, or the caches haven't expired: wait up to 10 minutes)
- [ ] 10 live dry-runs on real Greenhouse postings: `pnpm ja-runner dry-run <posting url> --resume <a PDF>`. For each, check the screenshot in `.local/dry-runs/`: every planned field filled correctly, especially the comboboxes, the location, and the phone country picker (derived from the dial code: +1 is assumed to be the United States). The output must say the submission POST was blocked or never attempted. Tell the agent about any field that was wrong or any form it stopped on
- [ ] `pnpm ja-runner install` (launchd, every 15 minutes while you're logged in); check Settings shows the heartbeat within 15 minutes
- [ ] Turn on submissions in Settings when you're ready, then watch the first 5 real submissions (run `pnpm ja-runner run --max 1` in a terminal to watch each one). Each must end `submitted` with before and after screenshots on the application page. Complete any challenge in the open Chrome window when notified
- [ ] If an attempt ends in `needs_attention`, check the screenshots and the employer's site or your email before retrying: a duplicate is worse than a miss

## 7. Email (M8)

SES receiving on a subdomain of your GoDaddy domain (D-032). Setup details and the Gmail filter: [email.md](email.md#setup-option-a). Your root domain's mail is untouched.

- [ ] Choose the subdomain (e.g. `in.<yourdomain>`) and redeploy with `/deploy`, exporting (now and on every later deploy, or the inbox stack is left out of the app) `INBOX_DOMAIN=in.<yourdomain>` and `INBOX_FORWARDER=<your Gmail address>` (adds `JobAgentInbox`, the `inbox/` lifecycle rule and SES's write permission on `inbox/raw/`)
- [ ] In GoDaddy DNS for your domain, add the records from the `JobAgentInbox` outputs: an **MX** record, host `in` (your subdomain's label), value `inbound-smtp.us-east-1.amazonaws.com`, priority 10; and the three **CNAME** records from `InboxDkimRecord1–3` (GoDaddy's host field wants the name without your root domain). Wait until the SES console shows the identity verified
- [ ] Activate the rule set once: `aws ses set-active-receipt-rule-set --rule-set-name job-agent-inbox` (only one rule set is active per region; if the account already has one, tell the agent)
- [ ] In Gmail, Settings → Forwarding → add `jobs@in.<yourdomain>`. The confirmation email is refused by the inbox gate (not relayed by you), so read its code from S3: `aws s3 ls s3://<ArtifactsBucketName>/inbox/raw/`, then `aws s3 cp s3://<ArtifactsBucketName>/inbox/raw/<newest id> - | grep -i confirmation` (ignore `AMAZON_SES_SETUP_NOTIFICATION`: SES's own test write when the rule was created)
- [ ] Create the Gmail filter that forwards only job mail (from `greenhouse-mail.io OR greenhouse.io OR hire.lever.co OR ashbyhq.com`, plus subjects such as `"your application" OR "thank you for applying" OR "security code" OR interview`). Keep it narrow: the filter is the privacy boundary
- [ ] Send a test: forward one real ATS confirmation by hand, then check the Inbox page (or the application's Emails section) shows it, and the `inbox` log group shows `email processed`, not `email refused`. If it says `not_forwarded` or `sender_unauthenticated`, tell the agent the reason and the envelope sender Gmail used (D-032 marks the Gmail envelope and SPF pass as unverified)
- [ ] Acceptance: over your next real submissions, confirm that a confirmation, a rejection and an interview email each landed on the right application, with the rejection and interview moving the status (`submitted → rejected` / `interviewing`), and that you got the interview alert. Tell the agent about any email that was misclassified, unmatched or matched to the wrong application (the rule id is on the event): new templates become new rules and fixtures
- [ ] If a Greenhouse form asks for a security code during a watched submission, check that the runner typed it (the log says `entering the relayed code`) and the attempt ended `submitted`

## Done

Move ticked items here with the date, so the hand-overs stay short.
