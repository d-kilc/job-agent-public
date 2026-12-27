import type { DocumentRevision } from "@job-agent/core";
import type { TailorStageResult } from "@job-agent/pipeline";

/** One eval posting after the stage ran against it. */
export interface TailorEvalItem {
  jobId: string;
  title: string;
  companyName: string;
  result: TailorStageResult;
  /** The revision the stage wrote (null when it never got that far). */
  revision: DocumentRevision | null;
}

export interface TailorEvalSummary {
  total: number;
  ready: number;
  /** Fidelity still failing after the regeneration: the application went to needs_attention. */
  fidelityFailed: number;
  /** Any other failure (refusal, invalid output, render error, missing posting). */
  errors: number;
  /** Ready items that needed the regeneration pass. */
  regenerated: number;
  /** The pass criterion: a revision in review whose fidelity summary is not clean. Must be 0. */
  violationsReachingReview: number;
  overPageLimit: number;
  openQuestions: number;
  llmAnswers: number;
  costUsd: number;
}

export function summarizeTailorEval(
  items: readonly TailorEvalItem[],
  pageLimit: number,
): TailorEvalSummary {
  const summary: TailorEvalSummary = {
    total: items.length,
    ready: 0,
    fidelityFailed: 0,
    errors: 0,
    regenerated: 0,
    violationsReachingReview: 0,
    overPageLimit: 0,
    openQuestions: 0,
    llmAnswers: 0,
    costUsd: 0,
  };
  for (const { result, revision } of items) {
    if (result.outcome === "ready_for_review") {
      summary.ready += 1;
      summary.costUsd += result.usage.costUsd;
      summary.openQuestions += result.openQuestions;
      summary.llmAnswers += result.llmAnswers;
      if (result.fidelity.attempt > 1) summary.regenerated += 1;
      if (!result.fidelity.passed) summary.violationsReachingReview += 1;
      if (revision?.resumePages !== null && revision?.resumePages !== undefined) {
        if (revision.resumePages > pageLimit) summary.overPageLimit += 1;
      }
    } else if (result.outcome === "needs_attention") {
      summary.costUsd += result.usage.costUsd;
      if (result.reason === "fidelity_failed") summary.fidelityFailed += 1;
      else summary.errors += 1;
    } else {
      summary.errors += 1;
    }
  }
  return summary;
}

function outcomeCell(item: TailorEvalItem): string {
  const { result } = item;
  switch (result.outcome) {
    case "ready_for_review":
      return `ready${result.fidelity.attempt > 1 ? " (regenerated)" : ""}, ${String(result.fidelity.issueCount)} issues, ${String(item.revision?.resumePages ?? "?")}p, $${result.usage.costUsd.toFixed(2)}`;
    case "needs_attention":
      return `${result.reason}, $${result.usage.costUsd.toFixed(2)}`;
    case "budget_exhausted":
    case "lost_race":
    case "missing":
    case "paused":
    case "stale":
      return result.outcome;
  }
}

export function renderTailorEval(items: readonly TailorEvalItem[], pageLimit: number): string {
  const summary = summarizeTailorEval(items, pageLimit);
  const width = Math.max(5, ...items.map((i) => `${i.title} @ ${i.companyName}`.length));
  const rows = items.map(
    (item) => `${`${item.title} @ ${item.companyName}`.padEnd(width)}  ${outcomeCell(item)}`,
  );
  const verdict =
    summary.violationsReachingReview === 0 && summary.overPageLimit === 0
      ? "PASS: no fidelity violation reached review and every resume is within the page limit"
      : `FAIL: ${String(summary.violationsReachingReview)} violation(s) reached review, ${String(summary.overPageLimit)} over the page limit`;
  return [
    ...rows,
    "",
    `${String(summary.ready)} of ${String(summary.total)} ready for review (${String(summary.regenerated)} regenerated once), ${String(summary.fidelityFailed)} failed fidelity twice, ${String(summary.errors)} other failures`,
    `${String(summary.openQuestions)} open question(s), ${String(summary.llmAnswers)} LLM-drafted answer(s), $${summary.costUsd.toFixed(2)} in total${summary.total > 0 ? ` ($${(summary.costUsd / summary.total).toFixed(2)} per posting)` : ""}`,
    verdict,
  ].join("\n");
}
