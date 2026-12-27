# Scoring eval

The dataset the score step is tuned against ([docs/llm.md#evals](../../docs/llm.md#evals)). Postings are public job ads; the labels are the owner's opinion. The set is empty in this public copy: build your own with the steps below.

| File            | What                                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `postings.json` | The sampled postings as normalised `Job` objects (HTML dropped to keep the file small). Written by `ja eval sample`; don't edit by hand.                     |
| `labels.yaml`   | One item per posting: `jobId`, title, company and URL for context, and `label` (`apply`, `maybe`, `no`, or `null` until you decide) plus an optional `note`. |

## Workflow

```sh
pnpm ja discover                    # fresh postings in .local/discovery
pnpm ja eval sample --count 50      # adds postings that pass your filters, spread across companies
$EDITOR evals/scoring/labels.yaml   # set every label
pnpm ja eval score                  # scores the labelled set and reports agreement, histogram, cost
pnpm ja eval score --effort medium  # compare settings; results land in .local/evals/
```

Labelling guide: `apply` means you would want a tailored application sent; `maybe` means you'd look twice; `no` means you wouldn't apply. Label on the posting alone, not on what you expect the model to say.

`ja eval sample` keeps existing labels and only adds new postings up to `--count`, so the set can grow over time. Re-sample after changing filters if the mix no longer reflects what gets scored. After tightening the filters, remove the postings they now reject (the pipeline never scores them) before topping the set up again; `ja eval score` skips the filters, so it won't drop them for you. The current set and its results: D-034.

## Targets

At the configured threshold (`scoring.minScoreToTailor`): at least 80% of `apply` postings score at or above it, and at most 20% of the postings at or above it are labelled `no`. The report's threshold sweep shows where those hold.
