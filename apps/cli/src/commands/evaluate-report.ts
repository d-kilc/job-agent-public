import type { EvaluationRun, FilterRuleId, JobEvaluation } from "@job-agent/core";
import { rankEvaluations } from "@job-agent/pipeline";

/** `.local/evaluations/<timestamp>.json`, with a filesystem-safe timestamp. */
export function evaluationFileName(startedAt: string): string {
  return `${startedAt.replace(/[:.]/g, "-")}.json`;
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + " ".repeat(width - text.length);
}

function clip(text: string, width: number): string {
  return text.length <= width ? text : `${text.slice(0, width - 1)}…`;
}

/** How many jobs each rule rejected (a job can count under several rules). */
export function filterCounts(run: EvaluationRun): Partial<Record<FilterRuleId, number>> {
  const counts: Partial<Record<FilterRuleId, number>> = {};
  for (const e of run.evaluations) {
    for (const r of e.filter.results) {
      if (!r.passed) counts[r.rule] = (counts[r.rule] ?? 0) + 1;
    }
  }
  return counts;
}

export function renderFilterSummary(run: EvaluationRun): string {
  const counts = filterCounts(run);
  const lines = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([rule, n]) => `  ${pad(rule, 16)} ${n}`);
  return [
    `${run.totalJobs} jobs, ${run.filteredOut} filtered out, ${run.totalJobs - run.filteredOut} passed the filters`,
    ...lines,
  ].join("\n");
}

/** The one-line "why" for a ranked row: the first deal-breaker, else the first gap, else a strength. */
export function whyLine(e: JobEvaluation): string {
  if (e.fit === null) return "";
  const first = e.fit.dealBreakers[0] ?? e.fit.gaps[0] ?? e.fit.strengths[0] ?? "";
  const prefix =
    e.fit.dealBreakers.length > 0 ? "deal-breaker: " : e.fit.gaps.length > 0 ? "gap: " : "";
  return `${prefix}${first}`;
}

/**
 * The ranked table: best first, effective score (an asterisk marks a deal-breaker cap), decision,
 * title, company and the first reason. Posting content is public, so titles are fine to print.
 */
export function renderRankedTable(run: EvaluationRun, top = 50): string {
  const ranked = rankEvaluations(run.evaluations).slice(0, top);
  if (ranked.length === 0) return "no jobs were scored";
  const widths = { title: 44, company: 22 };
  const header = `${pad("#", 3)} ${pad("score", 6)} ${pad("decision", 15)} ${pad("title", widths.title)} ${pad("company", widths.company)} why`;
  const rows = ranked.map((e, i) => {
    const score = `${String(e.policy?.effectiveScore ?? "?")}${e.policy?.capped === true ? "*" : ""}`;
    return `${pad(String(i + 1), 3)} ${pad(score, 6)} ${pad(e.policy?.decision ?? "", 15)} ${pad(clip(e.title, widths.title), widths.title)} ${pad(clip(e.companyName, widths.company), widths.company)} ${clip(whyLine(e), 70)}`.trimEnd();
  });
  const failed = run.evaluations.filter((e) => e.error !== null);
  const failedLines =
    failed.length > 0
      ? [
          "",
          `${failed.length} failed to score:`,
          ...failed.map(
            (e) =>
              `  ${e.title} @ ${e.companyName}: ${e.error?.kind ?? ""} ${e.error?.message ?? ""}`,
          ),
        ]
      : [];
  return [header, ...rows, ...failedLines].join("\n");
}

export function renderUsageSummary(run: EvaluationRun): string {
  const u = run.usage;
  const calls = run.scored + run.failed;
  const input = u.inputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens;
  const cacheShare = input === 0 ? 0 : Math.round((100 * u.cacheReadInputTokens) / input);
  const perJob = run.scored === 0 ? 0 : u.costUsd / run.scored;
  const elapsed = (Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000;
  return (
    `${run.scored} scored, ${run.failed} failed in ${elapsed.toFixed(1)}s; ` +
    `$${u.costUsd.toFixed(3)} total, $${perJob.toFixed(4)} per scored job; ` +
    `${calls} calls, ${input} input tokens (${cacheShare}% cache reads), ${u.outputTokens} output tokens`
  );
}
