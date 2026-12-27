# @job-agent/runner

`ja-runner`, the local submission runner. It claims approved applications from the API, fills the employer's hosted form in real Google Chrome, and reports the outcome with screenshots. The full design, safety rules and run sequence are in [docs/runner.md](../../docs/runner.md).

This is the only package that may depend on Playwright (`playwright-core`, pinned).

## Use

```sh
pnpm ja-runner login <WebUrl>    # token into the Keychain; prints the put-secret-value command
pnpm ja-runner status
pnpm ja-runner dry-run <posting url> --resume <pdf>   # never submits
pnpm ja-runner inspect <posting url>
pnpm ja-runner run --max 1      # watch one real submission
pnpm ja-runner install          # launchd, every 15 minutes
```

Run from the repo root; the root package links the bin, as it does for `pnpm ja`.

## Layout

| File                                                                                  | What                                                                             |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `src/main.ts`                                                                         | The citty commands                                                               |
| `src/run.ts`                                                                          | `processPacket` and `runOnce`: the run sequence and the safety rules             |
| `src/adapters/`                                                                       | `ApplyAdapter` and the Greenhouse adapter (open, inspect, fill, submit, observe) |
| `src/compare.ts`                                                                      | Live form vs. reviewed questions and plan (`form_changed`)                       |
| `src/outcome.ts`                                                                      | Page state → `SubmitOutcome`, and outcome → failure reason                       |
| `src/browser.ts`                                                                      | Persistent Chrome context, screenshots, traces, the dry-run network block        |
| `src/api.ts`                                                                          | The `/api/runner/*` client                                                       |
| `src/dry-run.ts`                                                                      | The plan from the local profile, and the sanitised fixture copy                  |
| `src/keychain.ts`, `src/config.ts`, `src/launchd.ts`, `src/notify.ts`, `src/files.ts` | Token, config, launchd agent, macOS notifications, downloads and uploads         |
| `fixtures/greenhouse/`                                                                | Fictional, sanitised Greenhouse form and confirmation pages for the e2e tests    |

## Tests

```sh
pnpm vitest run --project @job-agent/runner     # unit tests, part of pnpm test
pnpm --filter @job-agent/runner exec playwright-core install chromium-headless-shell   # once
pnpm --filter @job-agent/runner test:e2e        # Playwright against the fixture forms, served locally
```

The e2e tests use Playwright's Chromium headless shell, never Google Chrome, and never touch the network beyond `127.0.0.1`.
