# Tailoring eval

Runs the whole tailor stage ([docs/pipeline.md#4-tailor](../../docs/pipeline.md#4-tailor)) against real postings with your real profile, in memory, and reports what would have reached review. It spends money: about the cost of one application per posting (the estimate is printed and confirmed first, and the daily budget applies).

| File            | What                                                                                                                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `postings.json` | Optional: the postings to tailor against, as normalised `Job` objects (the format `ja eval sample` writes). Without it, the command takes the scoring eval's postings labelled `apply` (then `maybe`), so the set is the jobs you would actually want to apply to. |

```sh
pnpm ja eval tailor --limit 10            # tailors up to 10 postings; asks before spending
pnpm ja eval tailor --limit 10 --yes      # no prompt (the budget check still applies)
pnpm ja eval tailor --from .local/discovery/<file>.json --limit 5   # from a discovery file instead
```

Each run writes `.local/evals/tailor-<timestamp>.json` (every stage result, revision and fidelity report) and the rendered PDFs to `.local/evals/tailor-<timestamp>/`, for your spot ratings and the `resume-fidelity-reviewer` agent.

## Pass criteria

- **Zero fidelity violations reaching review.** A revision in `ready_for_review` must have a clean fidelity summary. A posting whose documents still fail after the one regeneration goes to `needs_attention`, which is a cost but not a violation; a violation in review fails the run.
- **Every resume within the page limit** (one page, or two with more than ten years of experience).
- Requirement coverage and tone are yours to judge from the PDFs: note anything you would edit, because the edit rate in real reviews is the production signal.

Prompt changes to tailor-resume, verify-fidelity or cover-letter ship with a run of this eval in the pull request description.
