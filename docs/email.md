# Inbound email (M8 ✅)

Emails close the loop: they confirm submissions, carry verification codes the runner needs, and announce rejections and interviews.

## What we need from email

| Kind               | Example                                               | Effect                                                                                                                                                          |
| ------------------ | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Confirmation       | "Thank you for applying to Acme"                      | Recorded on the timeline. After an unclear runner attempt (`needs_attention`) it **suggests** `submitted`, which you apply; it never moves `submitting` (D-029) |
| Verification code  | "Your security code is 123456"                        | Stored with a 15-minute TTL; the runner fetches it during submission                                                                                            |
| Rejection          | "We've decided to move forward with other candidates" | `submitted → rejected` (and `interviewing → rejected`)                                                                                                          |
| Interview request  | "We'd like to schedule a call"                        | `submitted → interviewing`, plus an alert                                                                                                                       |
| Other or unmatched | Newsletters, recruiter spam                           | Shown in the Inbox page's unmatched list for you to link or dismiss                                                                                             |

Only a **rules-classified** email with a **strong match** (an ATS job link, or the company and the title) changes a status by itself, and only along the three transitions above (`actor: email`). An email the model classified, a company-only match, one you linked by hand, and any email about a `needs_attention` application only suggest a status: the application page shows the suggestion with an "Apply" button (D-032).

## Getting the mail: options

You apply with your normal email address, so mail arrives in your personal inbox. Copies need to reach AWS. **Decided: option A** (D-032). The options as they were weighed:

| Option                                                  | How                                                                                                                                                                                          | Pros                                                                                    | Cons                                                                                                                                                            |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Forward to SES (recommended if you own a domain)** | Point the MX of a subdomain (e.g. `in.yourdomain.com`) at SES inbound in us-east-1. A filter in your inbox forwards mail from ATS senders and matching subjects to `jobs@in.yourdomain.com`. | Push-based, near-instant, no credentials to your inbox, only job mail leaves your inbox | Needs a domain and a DNS change; your inbox's forwarding setup asks you to confirm the forwarding address (the confirmation lands in S3, where you can read it) |
| B. IMAP polling                                         | Lambda polls your inbox every minute over IMAP with an app password, filtered by sender                                                                                                      | No domain needed                                                                        | A stored credential with broad inbox access; providers are phasing out app passwords; polling adds delay                                                        |
| C. Mail provider API (e.g. Gmail API)                   | OAuth app with read scope                                                                                                                                                                    | Fine-grained                                                                            | Personal apps in "testing" status get refresh tokens that expire after about 7 days; restricted scopes need verification                                        |

## Setup (option A)

The steps are in [owner-todo.md §7](owner-todo.md#7-email-m8). In short:

1. Pick a subdomain of a domain you own, e.g. `in.yourdomain.com`. Your root domain's mail is untouched.
2. Deploy with `INBOX_DOMAIN=in.yourdomain.com` and `INBOX_FORWARDER=<your mailbox address>`. The `JobAgentInbox` outputs list the records to add.
3. At your DNS host (GoDaddy: _DNS → Add record_): an **MX** record, host `in`, value `inbound-smtp.us-east-1.amazonaws.com`, priority 10; and the three **CNAME** DKIM records (host = the record name without your root domain). SES shows the domain verified within the hour.
4. Activate the rule set once: `aws ses set-active-receipt-rule-set --rule-set-name job-agent-inbox`.
5. In Gmail: _Settings → Forwarding_, add `jobs@in.yourdomain.com`. Google emails a confirmation code there, and the inbox gate refuses that email (it is not relayed by you), so read it from S3: `aws s3 ls s3://<bucket>/inbox/raw/` then `aws s3 cp s3://<bucket>/inbox/raw/<id> -`. Then create a filter that forwards only job mail: from `greenhouse-mail.io OR greenhouse.io OR hire.lever.co OR ashbyhq.com`, or subjects like `"your application" OR "thank you for applying" OR "security code" OR interview`. The filter is the privacy boundary: only what it forwards leaves your mailbox.

## Processing (option A)

Code: `services/inbox` (the Lambda: gate, parse) and `packages/pipeline/src/inbox` (classify, match, act, the code lookup).

1. **SES receipt rule** (`job-agent-inbox`): spam and virus scanning on, TLS required, recipient `jobs@<INBOX_DOMAIN>`. Store the raw message in S3 `inbox/raw/<SES message id>`, then invoke the `inbox` Lambda (asynchronously; two retries, then the failure queue and an alarm).
2. **Gate:** spam and virus verdicts `PASS`, the envelope sender is your mailbox (`INBOX_FORWARDER`, any `+tag`), and SPF passed (DKIM alone doesn't count: any domain can sign its own mail). Otherwise the email is refused (logged by message id) and expires with the raw mail.
3. **Parse** with `mailparser`: the text part, or an HTML-only body converted to text by our `htmlToText` (mailparser's converter uppercases headings, which would corrupt a case-sensitive code). Attachments dropped. Text capped at 50,000 characters.
4. **Classify:** rules first (`classify.ts`: a code request, then rejection, interview and confirmation phrases; a rejection or interview phrase that is hypothetical in its sentence, after "if", "once", "will reach out" and the like, doesn't count; a "confirmation code" in a thank-you note is a reference number; codes are 4–12 character tokens near "security code" and similar, with a digit, all capitals, or Greenhouse's 8 mixed-case letters). An email no rule claims goes to the LLM fallback ([llm.md](llm.md#classify-email-m8)) only when it is plausibly about an application (an ATS sender or a company match) and the daily LLM budget allows. The model never yields a code.
5. **Match** (`match.ts`): an ATS job link in the text (job id) → the company (hint from the subject or sender name, or the company named in the text) and, to break ties, the title, against applications in `submitting`, `submitted`, `needs_attention` or `interviewing` changed in the last 120 days → otherwise unmatched, listing equally good candidates.
6. **Act** (`process.ts`): store any code as a `VerificationCode`, apply an automatic status change (rules-classified and strongly matched only) through `transition()` with `actor: email` (conditional on the status), write the `InboxEvent` (one per message id: a redelivery is a no-op), and alert on an interview request (a link only, no email content).

Security: accept only mail that passes the gate. Never render email HTML in the web app: the excerpt is a text node. Logs carry message ids, kinds, rule ids and job ids, never addresses, subjects, text or codes (invariant 5). Raw mail expires after 90 days, and so do unmatched and dismissed events (TTL). Emails are third-party text (invariant 6): the rules only read them, the model's step has no tools and its answer is a kind and two hints, and no email can approve, retry or move `submitting`. Only job-related mail is forwarded, because the forwarding filter is the privacy boundary.
