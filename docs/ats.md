# ATS integrations

## Which ATSes, and why

| ATS                                  | Discovery                            | Application form                                                                  | Plan                                            |
| ------------------------------------ | ------------------------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------- |
| **Greenhouse**                       | Public Job Board API, no key         | Hosted single page, no account. Form questions available from the API.            | Discovery M2, submission M7 (first)             |
| **Lever**                            | Public Postings API, no key          | Hosted single page, no account. Questions embedded in the page as JSON. hCaptcha. | Discovery M2, submission M9                     |
| **Ashby**                            | Public Posting API, no key           | Hosted single-page app, no account. Form definition not in the public API.        | Discovery M2, research spike then submission M9 |
| Workday                              | Unofficial per-tenant JSON endpoints | A separate account for every employer, multi-step wizard, email verification      | Out of scope v1 (backlog: prefill and hand-off) |
| iCIMS, Taleo, SuccessFactors, others | Varies                               | Accounts, wizards, heavy anti-automation                                          | Out of scope                                    |
| LinkedIn Easy Apply                  | –                                    | Terms prohibit automation; accounts get banned                                    | Never                                           |

All three in-scope ATSes publish job listings through unauthenticated APIs intended for career pages. Their application-submission APIs, however, require **the employer's** API key, so candidates must use the hosted forms. That is the runner's job ([runner.md](runner.md)).

`packages/ats/src/detect.ts` recognises URLs for all of the above (hosted boards, EU hosts, Greenhouse embeds, and company career pages carrying `gh_jid` / `ashby_jid`).

## Discovery APIs

General rules for every client:

- Validate the raw payload with a zod schema in `packages/ats/src/<ats>/schema.ts`. Declare only the fields we use: zod objects ignore unknown keys by default, so new ATS fields don't break us, and validation fails only on fields we depend on. Then normalise to `Job` in `normalize.ts`.
- Use `fetch` with a 15 s timeout. Retry 429 and 5xx up to three times with exponential backoff and jitter, honouring `Retry-After`. Never retry other 4xx; a 404 means the token is wrong or the board was removed, which is reported in the run stats.
- Send a generic `User-Agent` such as `job-agent/0.x (personal job search)`. Never put personal details in requests.
- Run at most 4 companies concurrently. Poll each board at most every 6 hours.
- Isolate failures per company: one broken board must not fail the run.
- Store the raw payload of each newly seen job in S3 (`posting.json`) for debugging and evals.

Implemented in `packages/ats` (M2): `http.ts` (`fetchJson`: timeout, retries, user agent), `html.ts` (`unescapeHtml`, `sanitizeHtml` with an allow-list of structural and inline tags plus `href`, `htmlToText`), `hash.ts` (`contentHash`: sha256 over title, sorted locations, workplace and employment type, compensation numbers and description text; the raw pay string and timestamps are excluded so unchanged postings hash identically run after run), `normalize/shared.ts` (locations, workplace inference, employment mapping, pay-range parsing), one folder per ATS (`schema.ts`, `client.ts`, `normalize.ts`, real-payload fixtures), and `discover.ts` (`discoverAll`: concurrency 4, per-company isolation, `DiscoveryRunResult`). Per-posting failures are counted as `skippedCount` and never fail the board; envelope failures are `schema` errors for that company only. Locally, `ja discover [--company <token>] [--json]` writes `{ run, jobs }` to `.local/discovery/<timestamp>.json`. _Measured 2026-12-15:_ 167 boards, 22,304 postings, 36 s, no failures.

### Greenhouse (_verified 2026-12-15_)

**List jobs:** `GET https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true`

Response: `{ jobs: Job[], meta: { total: number } }`. All jobs come back in one response (a large board returned 719). Fields observed on each job:

| Field                                                              | Type                                                                                                                                            | Notes                                                                                                                                        |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                               | number                                                                                                                                          | Job post id; our `externalId`                                                                                                                |
| `internal_job_id`                                                  | number                                                                                                                                          | Shared by posts of the same requisition                                                                                                      |
| `title`                                                            | string                                                                                                                                          |                                                                                                                                              |
| `location.name`                                                    | string                                                                                                                                          | Free text, may list several places (`"San Francisco, CA \| Seattle, WA"`)                                                                    |
| `absolute_url`                                                     | string                                                                                                                                          | Hosted page, e.g. `https://job-boards.greenhouse.io/{token}/jobs/{id}`. Some companies point this at their own careers page with `?gh_jid=`. |
| `content`                                                          | string                                                                                                                                          | **HTML-entity-escaped** HTML. Unescape, then sanitise.                                                                                       |
| `departments[]`                                                    | `{id, name, parent_id, child_ids}`                                                                                                              |                                                                                                                                              |
| `offices[]`                                                        | `{id, name, location, parent_id, child_ids}`                                                                                                    |                                                                                                                                              |
| `updated_at`, `first_published`                                    | ISO strings                                                                                                                                     | Use `first_published` for `postedAt`                                                                                                         |
| `requisition_id`, `language`, `company_name`                       | string                                                                                                                                          |                                                                                                                                              |
| `metadata`                                                         | array \| null                                                                                                                                   | `{ id, name, value, value_type }`; company-specific custom fields (e.g. `Location Type: On-Site`); often `null`                              |
| `data_compliance[]`                                                | `{type: "gdpr", requires_consent, requires_processing_consent, requires_retention_consent, retention_period, demographic_data_consent_applies}` | Drives consent checkboxes on the form                                                                                                        |
| `application_deadline`                                             | string \| null                                                                                                                                  |                                                                                                                                              |
| `ai_disclaimer`, `include_ai_disclaimer`, `ai_opt_out_request_url` | nullable                                                                                                                                        | Employer statements about AI use in hiring. Show them in review; answer any related question truthfully from the answer bank.                |

**One job with its form:** `GET https://boards-api.greenhouse.io/v1/boards/{token}/jobs/{id}?questions=true`

Adds:

- `questions[]`: `{ label, required, description?, fields: [{ name, type, values: [{ label, value }] }] }`. Observed `type` values are `input_text`, `input_file`, `textarea` and `multi_value_single_select`; expect `multi_value_multi_select` too. Standard fields appear as questions (`first_name`, `last_name`, `email`, `phone`, `resume`, `cover_letter`). Custom ones are named like `question_<id>`.
- `location_questions[]`: same shape (location autocomplete and so on).
- `compliance[]`: `{ type: "eeoc", description, questions: [...] }`, the voluntary EEO section (for example a `veteran_status` select).
- `demographic_questions`: object or null (newer demographic survey format).

So the whole Greenhouse form is known **before** a browser opens. Tailoring drafts every answer, you review them, and the runner only executes the reviewed plan. That is why Greenhouse goes first.

**Normalisation** (`packages/ats/src/greenhouse/normalize.ts`): `locations` comes from splitting `location.name` on `|` or `;` plus the office names, de-duplicated. `workplaceType` comes from a metadata field named like `Location Type`/`Remote`/`Work model` when present, otherwise it is inferred from the location, office and title text (`hybrid` beats `remote` beats `on-site`), otherwise `unknown`. `employmentType` comes from metadata named like `Employment type`/`Job type` when present, otherwise `unknown` (most boards don't say). `compensation` comes from a compensation-like metadata field or the first pay range in the content that parses cleanly (`$149,600 – $187,000`, `$120K—$150K`, hourly ranges), otherwise null; scoring can still read pay from the description. `postedAt` is `first_published`, falling back to `updated_at`. `applyUrl` is always the hosted page `https://job-boards.greenhouse.io/{token}/jobs/{id}` (the runner never works inside an embed), while `postingUrl` keeps `absolute_url`. A full run on 2026-12-15 normalised 108 boards with zero postings skipped.

**EU-hosted boards:** `job-boards.eu.greenhouse.io` serves some EU employers. The matching API host is presumably `boards-api.eu.greenhouse.io`. _Unverified:_ confirm when the first EU company is added, then update this line.

### Lever (_verified 2026-12-15_)

**List postings:** `GET https://api.lever.co/v0/postings/{site}?mode=json`

Response: a JSON array (a large site returned 312 in one call). `skip` and `limit` query parameters exist for paging; use them if a response is truncated. Fields observed:

| Field                                                                  | Type                                                          | Notes                                                                                                                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                                   | string (uuid)                                                 | `externalId`                                                                                                                                   |
| `text`                                                                 | string                                                        | Title                                                                                                                                          |
| `categories`                                                           | `{ commitment, department?, location, team, allLocations[] }` | `commitment` maps to employment type (for example "Full-time")                                                                                 |
| `workplaceType`                                                        | string                                                        | `onsite`, `hybrid`, `remote` or `unspecified`                                                                                                  |
| `country`                                                              | string                                                        | ISO country code                                                                                                                               |
| `createdAt`                                                            | number                                                        | Epoch milliseconds                                                                                                                             |
| `description` / `descriptionPlain`                                     | string                                                        | Full description                                                                                                                               |
| `descriptionBody` / `descriptionBodyPlain`, `opening` / `openingPlain` | string                                                        | Parts of the description                                                                                                                       |
| `lists[]`                                                              | `{ text, content }`                                           | Sections such as requirements (HTML content)                                                                                                   |
| `additional` / `additionalPlain`                                       | string                                                        | Closing text, often pay ranges                                                                                                                 |
| `salaryRange`                                                          | `{ min, max, currency, interval }` \| null                    | Use when present. `interval` values seen: `per-year-salary` (also expect `per-month-salary`, `per-hour-wage`); any ISO currency (`USD`, `PLN`) |
| `hostedUrl`, `applyUrl`                                                | string                                                        | `https://jobs.lever.co/{site}/{id}` and `.../apply`                                                                                            |

**EU-hosted sites** use `api.eu.lever.co` and `jobs.eu.lever.co`. Set `region: eu` on the company.

**Normalisation** (`packages/ats/src/lever/normalize.ts`): the description is reassembled as opening + each list as `<h3>` and `<ul>` + closing, then sanitised. `locations` is `categories.allLocations` (falling back to `location`); Lever keeps comma lists such as `NYC, SF, Remote` as one string and so do we. `workplaceType` maps `remote`/`hybrid`/`onsite` directly, and `unspecified` is inferred from text. `employmentType` maps `commitment`. `compensation` is `salaryRange` when present, otherwise the first clean range in `additionalPlain`. `postedAt` is `createdAt`. `department` is `categories.department`, falling back to `team`.

### Ashby (_verified 2026-12-15_)

**List jobs:** `GET https://api.ashbyhq.com/posting-api/job-board/{name}?includeCompensation=true`

Response: `{ apiVersion, jobs: Job[] }` (a large board returned 901). Fields observed:

| Field                                    | Type                                                 | Notes                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                     | string (uuid)                                        | `externalId`                                                                                                                                                                                                                                                                                                                                                                                                     |
| `title`, `department`, `team`            | string                                               |                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `employmentType`                         | string                                               | `FullTime`, `PartTime`, `Intern`, `Contract`, `Temporary`                                                                                                                                                                                                                                                                                                                                                        |
| `location`, `secondaryLocations[]`       | string, `{ location, address }[]`                    | Secondary locations are **objects** (`{ location: "US - Remote", address: {...} }`), not strings                                                                                                                                                                                                                                                                                                                 |
| `workplaceType`                          | string                                               | `OnSite`, `Hybrid`, `Remote`                                                                                                                                                                                                                                                                                                                                                                                     |
| `isRemote`, `isListed`                   | boolean                                              | **Skip `isListed: false`**                                                                                                                                                                                                                                                                                                                                                                                       |
| `address.postalAddress`                  | `{ addressLocality, addressRegion, addressCountry }` |                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `publishedAt`                            | ISO string                                           |                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `jobUrl`, `applyUrl`                     | string                                               | `https://jobs.ashbyhq.com/{name}/{id}` and `.../application`                                                                                                                                                                                                                                                                                                                                                     |
| `descriptionHtml`, `descriptionPlain`    | string                                               |                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `compensation`                           | object                                               | With `includeCompensation=true`: `{ compensationTierSummary: "$230K – $240K • Offers Equity", scrapeableCompensationSalarySummary, compensationTiers[], summaryComponents: [{ compensationType: "Salary" \| "Commission" \| "EquityPercentage" \| ..., interval: "1 YEAR" \| "1 MONTH" \| "1 HOUR" \| "NONE", currencyCode, minValue, maxValue }] }`. Often all-null/empty when the employer doesn't publish pay |
| `shouldDisplayCompensationOnJobPostings` | boolean                                              |                                                                                                                                                                                                                                                                                                                                                                                                                  |

**Normalisation** (`packages/ats/src/ashby/normalize.ts`): `isListed: false` postings are dropped. `locations` is `location` plus every `secondaryLocations[].location`. `workplaceType` maps `Remote`/`Hybrid`/`OnSite`, falling back to `isRemote` and then text inference. `employmentType` maps `FullTime`/`PartTime`/`Intern`/`Contract`/`Temporary`. `compensation` is the `Salary` row of `summaryComponents` (equity and commission rows are ignored), with `compensationTierSummary` kept as `raw`. `descriptionPlain` is the text; `descriptionHtml` is sanitised for display. `postedAt` is `publishedAt`.

## Closed postings

A job missing from its board's response in **two consecutive** successful runs is closed. If its application hasn't been submitted, move it to `closed`. One miss isn't enough, because boards occasionally return partial results. A failed run for a company never closes anything.

## Application forms (for the runner)

### Greenhouse

- Hosted page: `https://job-boards.greenhouse.io/{token}/jobs/{id}`. The form is on the same page. For company-site embeds (`boards.greenhouse.io/embed/job_app?...` or `?gh_jid=`), navigate straight to the hosted URL instead of working inside an iframe (`hostedUrl` in the runner's adapter).
- EEO section from `compliance`. GDPR consent checkboxes from `data_compliance`.
- Success shows as a confirmation page or message. Detect it by URL and by text, and record both. The confirmation email is the second signal (M8 ✅): it is recorded on the application's timeline, and after an unclear attempt it suggests `submitted` for you to apply (D-032).
- _Verified 2026-12-16 (live hosted pages, inspected for the M7 adapter):_
  - The form is `form#application-form`, server-rendered React. Inputs carry the API's `questions[].fields[].name` as both `id` and `name`, except location, which is `input#candidate-location` (API key `location`); hidden `latitude`/`longitude` inputs are filled by its autocomplete. Labels are `label[for=<id>]`, with a `*` marking required fields.
  - Selects are react-select comboboxes: `input#<name>[role=combobox]`, a placeholder `#react-select-<name>-placeholder`, a `button[aria-label="Toggle flyout"]` that opens the menu, and options `#react-select-<name>-option-<n>[role=option]`. The chosen label renders in the control; there is no native `<select>` to set.
  - The phone field comes with a required country combobox (`country`) that is not an API question.
  - Resume and cover letter are `input#resume[type=file]` and `input#cover_letter[type=file]`, next to "enter manually" buttons.
  - Submit is `button[type=submit]`. It validates in the page (an error element `<id>-error` per field), then sends a `fetch` POST to `boards.greenhouse.io/{token}/jobs/{id}` and navigates to `.../confirmation`.
  - Pages load Cloudflare Turnstile (`.application--turnstile`) and reCAPTCHA. Some employers add an emailed security code step (`security_code`) after submit. Since M8 the runner types the code the inbox relays ([email.md](email.md), [runner.md](runner.md#challenges)) and still hands the step to you if none arrives. The code email comes from `no-reply@us.greenhouse-mail.io` with the subject "Security code for your application to <Company>" and shows the code, case-sensitive, in a heading (_unverified: modelled on reported templates; check at the first live code_).
  - A missing posting returns 404 or a "no longer accepting applications" page.

### Lever

- Hosted form: `https://jobs.lever.co/{site}/{id}/apply`.
- _Verified 2026-12-15:_ core field names are `name`, `email`, `phone`, `org` (current company), `location`, `urls[LinkedIn]`, `urls[GitHub]`, `urls[Portfolio]`, `resume` (file) and `comments` (additional information).
- Custom questions are "cards": inputs named `cards[<uuid>][field<N>]`, each card with a hidden `cards[<uuid>][baseTemplate]` input whose value is JSON describing the card's fields, types, options and required flags. Parse it to get the questions before review, as with Greenhouse.
- **hCaptcha is present** (`h-captcha-response`). When a challenge is shown, the runner pauses for a human ([runner.md](runner.md#challenges)).
- EEO selects appear on US postings.

### Ashby

- Hosted form: `https://jobs.ashbyhq.com/{name}/{id}/application`. It's a single-page app.
- The public posting API doesn't include the form definition. The page loads it from an internal GraphQL endpoint (unofficial, may change). **Research spike in M9:** use the `ats-researcher` agent to document how to get the questions (internal endpoint vs. runner inspect mode), whether challenges are present, and how success shows. Record the findings here.

## Adding an ATS

Use the `add-ats` skill. It covers the raw schema, normaliser, fixtures, tests, the URL detector and updating this document.
