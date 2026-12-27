# Testing

## Layers

| Layer       | Tool                                         | What                                                                                                                                                                                                                                                                                                                                                  | Runs in CI                           |
| ----------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Unit        | Vitest                                       | Pure logic: normalisers, filters, state machine, fidelity checks, auto-approval policy, plan building, outcome classification                                                                                                                                                                                                                         | ✅                                   |
| Contract    | Vitest + JSON fixtures                       | ATS raw-payload schemas and normalisers against saved real payloads (`__fixtures__/`)                                                                                                                                                                                                                                                                 | ✅                                   |
| Integration | Vitest + DynamoDB Local (docker compose)     | The store contract (`packages/store/src/store-contract.ts`) against DynamoDB Local: conditional creates and saves, pagination, atomic counters. Runs when `DYNAMODB_ENDPOINT` is set (`docker compose up -d`, then `DYNAMODB_ENDPOINT=http://localhost:8000 pnpm test`), skipped otherwise; the same contract always runs against the in-memory store | ✅ (service container)               |
| Handler     | Vitest with fake dependencies                | Lambda handlers and API routes: validation, status codes, transitions                                                                                                                                                                                                                                                                                 | ✅                                   |
| Component   | Vitest + Testing Library (jsdom)             | Web pages and interactions                                                                                                                                                                                                                                                                                                                            | ✅                                   |
| Browser     | Playwright (`*.e2e.ts`)                      | Runner adapters against fictional fixture forms served locally: inspect, fill, submit to a confirmation, field errors, a missing posting, the dry-run network block (`pnpm --filter @job-agent/runner test:e2e`, needs Playwright's Chromium)                                                                                                         | ✅ (separate job, installs Chromium) |
| Rendering   | Vitest + Typst                               | Render the example profile, extract the PDF text, assert content order and page count (`packages/documents/src/render.test.ts`; skipped when no `typst` binary is found)                                                                                                                                                                              | ✅ (installs the pinned Typst)       |
| Infra       | Vitest + CDK assertions + cdk-nag            | Resource properties that matter (retention, encryption, auth) and security rules                                                                                                                                                                                                                                                                      | ✅                                   |
| Evals       | `ja eval score`, `ja eval tailor`            | LLM quality and cost ([llm.md](llm.md#evals), [evals/scoring](../evals/scoring/README.md), [evals/tailoring](../evals/tailoring/README.md)). `ja eval answers` is free and its cases also run as a unit test                                                                                                                                          | ❌ manual: costs money               |
| Live smoke  | `ja discover --company`, `ja-runner dry-run` | Real APIs and forms, never submitting                                                                                                                                                                                                                                                                                                                 | ❌ manual                            |

## Conventions

- Tests sit next to the code: `foo.ts` → `foo.test.ts`. Fixtures go in `__fixtures__/` beside the tests that use them.
- Unit and contract tests never touch the network. Inject `fetch`, the clock, IDs and the LLM client; there's no global mocking of modules unless it's unavoidable.
- Name tests for the behaviour they protect ("only reaches submitting from approved"), not for the function under test.
- Every invariant in [product.md](product.md#guardrails-enforced-in-code) has at least one test that fails if the invariant is broken.
- Fixtures from real ATS payloads keep their structure but are trimmed to a few jobs. Job postings are public, so they're fine to commit. **Never** commit real personal data in fixtures; use the example profile.
- Snapshot tests only for stable, reviewed output (rendered text order, for example), never for LLM output.

## CI

`.github/workflows/ci.yml` runs, in order: `format:check`, `lint` (type-aware), `typecheck`, `test` (with DynamoDB Local as a service container and the pinned Typst release installed to `.local/tools/typst`, so the store integration and rendering suites run), `build`, and `cdk synth` (with cdk-nag; it downloads the Typst layer). A second job, `e2e`, installs Playwright's Chromium headless shell and runs the runner's `*.e2e.ts` against the fixture forms. Locally, `pnpm check` runs the first four, and a pre-commit hook formats and lints staged files.

## Definition of done (every change)

1. `pnpm check` passes, and so do build and synth if touched.
2. New behaviour has tests; any invariant touched has its test.
3. Docs updated when behaviour or contracts changed; roadmap checkboxes ticked.
4. No PII, secrets or `.only` left in the diff.
