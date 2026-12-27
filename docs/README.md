# Job Agent documentation

These documents are the specification for the whole system. They are written for two readers: you, the owner and only user, and the coding agent (Claude Fable in Claude Code) that builds it milestone by milestone.

Code is the source of truth for **shapes** (`packages/core` zod schemas). These docs are the source of truth for **behaviour, constraints and intent**. When the two disagree, fix whichever one is wrong in the same change. A milestone isn't done while its docs are stale.

**Want to know how to use the app?** Read the [user guide](user-guide.md). It is written for the owner in plain language; everything else here is specification.

## Reading order

1. [product.md](product.md): what we are building, for whom, and the guardrails that never bend.
2. [architecture.md](architecture.md): components, runtime topology, main flows, repo layout.
3. [roadmap.md](roadmap.md): the build plan. Each milestone lists which docs to read before starting.

Then read the topic docs as a milestone needs them:

| Doc                                        | Covers                                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| [data-model.md](data-model.md)             | Entities, the application state machine, DynamoDB keys, S3 layout, idempotency                                     |
| [ats.md](ats.md)                           | Greenhouse / Lever / Ashby discovery APIs (verified), field mapping, application form facts, out-of-scope ATSes    |
| [pipeline.md](pipeline.md)                 | Discover → filter → score → tailor → review → submit → track: triggers, queues, limits, failure handling           |
| [llm.md](llm.md)                           | Every Claude call: model policy, structured outputs, prompts, fidelity checks, cost, evals                         |
| [documents.md](documents.md)               | Master profile, tailoring rules, resume and cover letter rendering (Typst), answer bank                            |
| [runner.md](runner.md)                     | The submission runner: local-first design, Playwright adapters, safety rules, challenges                           |
| [frontend-and-api.md](frontend-and-api.md) | Web app pages and review UX, HTTP API, auth                                                                        |
| [infrastructure.md](infrastructure.md)     | AWS stacks, IAM, security baseline, deployment, observability, cost, runbooks                                      |
| [email.md](email.md)                       | Inbound email: confirmations, verification codes, rejections, interview invites                                    |
| [security.md](security.md)                 | Threat model, PII, secrets, prompt injection, terms-of-service and ethics policy                                   |
| [testing.md](testing.md)                   | Test strategy, fixtures, CI gates, evals                                                                           |
| [decisions.md](decisions.md)               | Decision log and open questions                                                                                    |
| [owner-todo.md](owner-todo.md)             | The checklist of steps only the owner can do (credentials, deploys, eval labels, spend), batched across milestones |

## Working with these docs

- **One milestone at a time.** Take milestones from [roadmap.md](roadmap.md) in order. The `/milestone` skill loads the right docs, plans the work, and checks the acceptance criteria at the end.
- **Spec first.** If the docs don't cover a question, decide, write the decision into the relevant doc (and [decisions.md](decisions.md) if it is architectural), then build.
- **Verified vs. assumed.** Facts about third-party systems are marked _verified_ with a date when someone confirmed them against the live system. Anything unmarked is the best available knowledge: confirm it before depending on it, then mark it verified.
- **Keep it current.** Update the docs in the same change as the code. Tick roadmap checkboxes as work lands.
- **Owner-only steps go to [owner-todo.md](owner-todo.md).** When a milestone hands over something that needs credentials, money or a human (deploy, labels, live checks), add it there instead of blocking on it, and tick the matching roadmap box when the owner reports it done.
