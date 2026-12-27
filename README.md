# Job Agent

A personal job-search agent. It discovers relevant postings from company job boards (Greenhouse, Lever, Ashby), tailors a truthful resume, cover letter and form answers for each, puts them in a review queue, and submits the applications you approve.

> **New here, or wondering how something works? Read the [user guide](docs/user-guide.md).**
>
> **About this copy:** this is the public version of a private repository. The target companies and scoring labels are replaced with placeholders, and the commit history starts here.
>
> **Status:** M0–M8 are built and the app is deployed: discovery, scoring, tailoring, review, applying by hand and tracking are in use. The Greenhouse runner (M7) and email ingestion (M8) are built but still need the owner's setup steps in [docs/owner-todo.md](docs/owner-todo.md). Next is M9: Lever and Ashby. The build follows [docs/roadmap.md](docs/roadmap.md).

## Quick start

Prerequisites: [nvm](https://github.com/nvm-sh/nvm), pnpm 12 (with Node 26 active: `npm i -g pnpm@12`; pnpm 10 can't switch to it automatically), Docker (DynamoDB Local for the store tests), AWS CLI v2, and [Typst](https://typst.app) 0.15 (`brew install typst`, or the binary at `.local/tools/typst`) for rendering and its tests.

```sh
nvm install && nvm use      # Node 26 from .nvmrc
pnpm install
pnpm check                  # format, lint, typecheck, tests
pnpm ja config validate     # check your profile and target list
pnpm ja discover            # poll every board (writes .local/discovery/)
pnpm dev                    # web app on http://localhost:5173 (sign-in needs the deployed stacks; see .env.example)
```

Set up your profile (personal data stays out of git): see [profile/README.md](profile/README.md).

## Commands

| Command                                    | What it does                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `pnpm check`                               | Format check, lint, typecheck and all tests                                                                        |
| `pnpm test` / `pnpm test:watch`            | Vitest across all packages                                                                                         |
| `pnpm lint:fix` / `pnpm format`            | Autofix lint and formatting                                                                                        |
| `pnpm dev` / `pnpm build`                  | Web app dev server / production builds                                                                             |
| `pnpm --filter @job-agent/infra synth`     | Synthesize CDK stacks (cdk-nag security checks included)                                                           |
| `pnpm --filter @job-agent/infra diff`      | Preview infrastructure changes                                                                                     |
| `pnpm ja <command>`                        | The local CLI: see [apps/cli/README.md](apps/cli/README.md)                                                        |
| `pnpm ja-runner <command>`                 | The submission runner: see [services/runner/README.md](services/runner/README.md)                                  |
| `pnpm --filter @job-agent/runner test:e2e` | The runner's Playwright tests against fixture forms (needs `playwright-core install chromium-headless-shell` once) |

## Documentation

Everything about what's being built and why is in [docs/](docs/README.md): product, architecture, data model, ATS integrations, pipeline, LLM design, documents, runner, web app and API, infrastructure, email, security, testing, the roadmap, and the decision log.

Working with Claude Code: [CLAUDE.md](CLAUDE.md) gives the agent its orientation. Project skills and agents live in [.claude/](.claude/).

## Layout

```
apps/web            React tracker: review queue and detail, questions, jobs, applications, settings
apps/infra          AWS CDK: data, auth, pipeline, web and observability stacks (cdk-nag enforced)
apps/cli            the local `ja` command
packages/core       schemas, ids, application state machine, API contracts
packages/ats        ATS detection, discovery clients (Greenhouse, Lever, Ashby), Greenhouse form questions
packages/pipeline   filters, score policy, evaluate, tailor (fidelity checks, answer resolution, auto-approval), review actions
packages/llm        Claude steps (score, tailor, judge, cover letter, answers), prices and budget
packages/documents  Typst templates and PDF rendering
packages/store      Store interface: DynamoDB + S3, in-memory for tests
services/pipeline   discover, evaluate, tailor and digest Lambda handlers
services/api        the HTTP API (Hono)
config/             target companies
profile/            your profile, preferences and answers (gitignored)
evals/              scoring, tailoring and answers eval sets
docs/               specification
```
