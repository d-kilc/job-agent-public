import type { ScoringEvalLabel } from "@job-agent/core";

export interface LabelledScore {
  jobId: string;
  label: ScoringEvalLabel;
  /** The effective score after the deal-breaker cap; null when scoring failed. */
  effectiveScore: number | null;
}

export interface ThresholdMetrics {
  threshold: number;
  /** Labelled "apply" and scored at or above the threshold, over all "apply". Target ≥ 0.8. */
  applyRecall: number | null;
  /** Labelled "no" among everything at or above the threshold. Target ≤ 0.2. */
  noRateAboveThreshold: number | null;
  /** Labelled "apply" among everything at or above the threshold. */
  applyPrecision: number | null;
  above: number;
  counts: { apply: number; maybe: number; no: number };
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

/** Agreement with the labels at one threshold (docs/llm.md#evals). Unscored items are left out. */
export function thresholdMetrics(
  items: readonly LabelledScore[],
  threshold: number,
): ThresholdMetrics {
  const scored = items.filter(
    (i): i is LabelledScore & { effectiveScore: number } => i.effectiveScore !== null,
  );
  const above = scored.filter((i) => i.effectiveScore >= threshold);
  const count = (label: ScoringEvalLabel, list: readonly LabelledScore[]) =>
    list.filter((i) => i.label === label).length;
  return {
    threshold,
    applyRecall: ratio(count("apply", above), count("apply", scored)),
    noRateAboveThreshold: ratio(count("no", above), above.length),
    applyPrecision: ratio(count("apply", above), above.length),
    above: above.length,
    counts: {
      apply: count("apply", scored),
      maybe: count("maybe", scored),
      no: count("no", scored),
    },
  };
}

export const SWEEP_THRESHOLDS = [40, 50, 55, 60, 65, 70, 75, 80, 85, 90];

export function thresholdSweep(items: readonly LabelledScore[]): ThresholdMetrics[] {
  return SWEEP_THRESHOLDS.map((t) => thresholdMetrics(items, t));
}

export interface HistogramBucket {
  from: number;
  to: number;
  apply: number;
  maybe: number;
  no: number;
}

/** Ten-point buckets (the top one is 90–100) by label. */
export function histogram(items: readonly LabelledScore[]): HistogramBucket[] {
  const buckets: HistogramBucket[] = Array.from({ length: 10 }, (_, i) => ({
    from: i * 10,
    to: i === 9 ? 100 : i * 10 + 9,
    apply: 0,
    maybe: 0,
    no: 0,
  }));
  for (const item of items) {
    if (item.effectiveScore === null) continue;
    const index = Math.min(9, Math.floor(item.effectiveScore / 10));
    const bucket = buckets[index];
    if (bucket) bucket[item.label] += 1;
  }
  return buckets;
}

const pct = (value: number | null) =>
  value === null ? "  n/a" : `${String(Math.round(value * 100)).padStart(3)}%`;
const bar = (n: number) => "█".repeat(n);

export const TARGET_APPLY_RECALL = 0.8;
export const TARGET_NO_RATE = 0.2;

export function renderMetrics(items: readonly LabelledScore[], threshold: number): string {
  const m = thresholdMetrics(items, threshold);
  const unscored = items.length - (m.counts.apply + m.counts.maybe + m.counts.no);
  const verdict = (ok: boolean | null) => (ok === null ? "" : ok ? "  ✓" : "  ✗");
  const lines = [
    `${items.length} labelled postings (apply ${m.counts.apply}, maybe ${m.counts.maybe}, no ${m.counts.no}${unscored > 0 ? `, ${unscored} unscored` : ""}), threshold ${threshold}`,
    `  recall of "apply" at or above threshold   ${pct(m.applyRecall)}   target ≥ ${pct(TARGET_APPLY_RECALL).trim()}${verdict(m.applyRecall === null ? null : m.applyRecall >= TARGET_APPLY_RECALL)}`,
    `  "no" among those at or above threshold    ${pct(m.noRateAboveThreshold)}   target ≤ ${pct(TARGET_NO_RATE).trim()}${verdict(m.noRateAboveThreshold === null ? null : m.noRateAboveThreshold <= TARGET_NO_RATE)}`,
    `  "apply" among those at or above threshold ${pct(m.applyPrecision)}   (${m.above} postings would be tailored)`,
    "",
    "score histogram (effective score; a = apply, m = maybe, n = no)",
    ...histogram(items)
      .slice()
      .reverse()
      .map((b) =>
        `  ${String(b.from).padStart(2)}–${String(b.to).padEnd(3)} ${bar(b.apply).padEnd(0)}${b.apply > 0 ? ` a${b.apply}` : ""}${b.maybe > 0 ? ` ${bar(b.maybe)} m${b.maybe}` : ""}${b.no > 0 ? ` ${bar(b.no)} n${b.no}` : ""}`.trimEnd(),
      ),
    "",
    "threshold sweep (pick the lowest threshold that meets both targets)",
    "  thr  apply recall  no-rate  tailored",
    ...thresholdSweep(items).map(
      (s) =>
        `  ${String(s.threshold).padEnd(4)} ${pct(s.applyRecall).padStart(12)}  ${pct(s.noRateAboveThreshold).padStart(7)}  ${String(s.above).padStart(8)}${s.threshold === threshold ? "  ← current" : ""}`,
    ),
  ];
  return lines.join("\n");
}
