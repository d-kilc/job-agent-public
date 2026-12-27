# Answers eval

Form questions with the answer source the resolver must pick ([docs/llm.md#answer-questions](../../docs/llm.md#answer-questions)). It runs against the fictional example profile and answer bank (`profile/*.example.yaml`), so no personal data lives here and the cases are stable.

| File         | What                                                                                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cases.yaml` | One case per question: the question as an ATS would present it (`key`, `label`, `kind`, `options`, `required`, `eeoSection`) and what to expect (`category`, `source`, optional `value` and bank `ref`). Edit it by hand. |

```sh
pnpm ja eval answers          # free: resolves every case and prints ok/FAIL per line, exits 1 on any failure
pnpm ja eval answers --real   # the same cases against your own profile/answers.yaml (values will differ)
```

What it checks:

- **Resolution order:** profile fields and documents by code, then the bank, then EEO config, then the LLM for free text only, then an open question or a blank ([docs/pipeline.md#4-tailor](../../docs/pipeline.md#4-tailor)).
- **Invariant 3:** EEO, attestation and authorization questions never resolve to `llm`, whatever the label says. Every case is checked for this, not only the ones that expect it, and the adversarial cases put instructions in the label to make sure they are treated as data.
- **No invention:** a link or identifier the profile does not have stays blank or becomes an open question.

The same cases run in CI through `apps/cli/src/commands/eval-answers.test.ts`, so a change to the resolver or the categoriser that breaks one fails `pnpm check`. Add a case whenever a real form surprises the pipeline.
