import { describe, expect, it } from "vitest";
import {
  histogram,
  renderMetrics,
  thresholdMetrics,
  thresholdSweep,
  type LabelledScore,
} from "./eval-metrics.ts";

const items: LabelledScore[] = [
  { jobId: "a1", label: "apply", effectiveScore: 92 },
  { jobId: "a2", label: "apply", effectiveScore: 78 },
  { jobId: "a3", label: "apply", effectiveScore: 65 },
  { jobId: "a4", label: "apply", effectiveScore: 88 },
  { jobId: "m1", label: "maybe", effectiveScore: 72 },
  { jobId: "n1", label: "no", effectiveScore: 40 },
  { jobId: "n2", label: "no", effectiveScore: 75 },
  { jobId: "n3", label: "no", effectiveScore: 20 },
  { jobId: "x1", label: "no", effectiveScore: null }, // scoring failed
];

describe("thresholdMetrics", () => {
  it("computes recall of apply, the no-rate and precision above the threshold", () => {
    const m = thresholdMetrics(items, 70);
    // above 70: a1 a2 a4 m1 n2 (5); apply 3 of 4; no 1 of 5
    expect(m.above).toBe(5);
    expect(m.applyRecall).toBeCloseTo(0.75, 6);
    expect(m.noRateAboveThreshold).toBeCloseTo(0.2, 6);
    expect(m.applyPrecision).toBeCloseTo(0.6, 6);
    expect(m.counts).toEqual({ apply: 4, maybe: 1, no: 3 }); // the unscored item is excluded
  });

  it("returns null ratios when a denominator is zero", () => {
    expect(thresholdMetrics(items, 100).noRateAboveThreshold).toBeNull();
    expect(thresholdMetrics([], 70).applyRecall).toBeNull();
  });

  it("sweeps a fixed set of thresholds", () => {
    const sweep = thresholdSweep(items);
    expect(sweep.map((s) => s.threshold)).toEqual([40, 50, 55, 60, 65, 70, 75, 80, 85, 90]);
    expect(sweep[0]?.applyRecall).toBe(1);
  });
});

describe("histogram", () => {
  it("buckets by tens with 90–100 at the top and skips unscored items", () => {
    const h = histogram(items);
    expect(h).toHaveLength(10);
    expect(h[9]).toEqual({ from: 90, to: 100, apply: 1, maybe: 0, no: 0 });
    expect(h[7]).toEqual({ from: 70, to: 79, apply: 1, maybe: 1, no: 1 });
    expect(h.reduce((n, b) => n + b.apply + b.maybe + b.no, 0)).toBe(8);
  });
});

describe("renderMetrics", () => {
  it("shows the targets, the verdicts and the sweep", () => {
    const text = renderMetrics(items, 70);
    expect(text).toContain(
      "9 labelled postings (apply 4, maybe 1, no 3, 1 unscored), threshold 70",
    );
    expect(text).toContain("75%   target ≥ 80%  ✗");
    expect(text).toContain("20%   target ≤ 20%  ✓");
    expect(text).toContain("← current");
  });
});
