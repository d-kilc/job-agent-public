---
name: add-ats
description: Add support for an applicant tracking system, either a discovery client (public job API to normalised Job) or a runner apply adapter (Playwright form filling), following the project's conventions. Use when implementing Greenhouse, Lever or Ashby integrations, or adding a new ATS.
---

# Add an ATS integration

Start from facts, not memory. If `docs/ats.md` doesn't have verified, recent (`_verified …_`) details for the part you're building, run the `ats-researcher` agent first.

## Discovery client (`packages/ats`)

1. **Enum:** if the ATS is new, add it to `AtsKind` and `DiscoveryAts` in `packages/core/src/ats.ts` (`JobId` derives its pattern from `DiscoveryAts`), and teach `detectAts()` its URLs, with tests.
2. **Files** in `packages/ats/src/<ats>/`:
   - `schema.ts`: zod schema for the raw payload. Strict about fields we use, tolerant of extra fields.
   - `client.ts`: `listJobs(company, deps)` using an injected `fetch`, a 15 s timeout, retry with backoff on 429/5xx honouring `Retry-After`, and a generic user agent.
   - `normalize.ts`: raw job to `Job` (`packages/core`): ids via `makeJobId`, locations, workplace and employment types, compensation, sanitised HTML and text, `contentHash`.
   - `__fixtures__/`: trimmed real payloads (two or three jobs, plus edge cases). Postings only, no personal data.
   - Tests: schema accepts the fixtures; the normaliser produces valid `Job`s with the expected mapped values; client retry and error behaviour with a fake `fetch`.
3. Register the client in the discovery registry so `discoverAll` dispatches on `company.ats`.
4. Smoke-test against one real board (`ja discover --company <token>` once the CLI exists).
5. Update `docs/ats.md` (mapping notes, any newly verified facts with dates).

## Apply adapter (`services/runner`)

Read `docs/runner.md` first; its safety rules are non-negotiable.

1. Implement `ApplyAdapter` in `services/runner/src/adapters/<ats>.ts`: `canHandle`, `open`, `inspect`, `fill`, `submit`. No business decisions in the adapter.
2. Make questions available **before review** where possible (an API, or JSON embedded in the page) and normalise them to `FormQuestions` at tailoring time. If they can only be read in the browser, document how inspect mode fills the gap.
3. Save sanitised fixture forms with `ja-runner inspect <url> --save-fixture` and write Playwright `*.e2e.ts` tests for `open`/`inspect`/`fill` against them.
4. Prove the dry-run network block works for this ATS (a test that a submit request is aborted).
5. Live dry-runs on at least 10 real postings; the owner checks screenshots. Then 5 watched real submissions, with the owner's go-ahead.
6. Document form facts in `docs/ats.md` and adapter notes in `docs/runner.md`.
