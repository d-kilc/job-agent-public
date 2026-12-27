import { describe, expect, it } from "vitest";
import { DEAL_BREAKER_CAP, applyScorePolicy } from "./score-policy.ts";

describe("applyScorePolicy", () => {
  it("sends a score at or above the threshold to tailoring", () => {
    expect(applyScorePolicy({ score: 70, dealBreakers: [] }, 70)).toEqual({
      effectiveScore: 70,
      capped: false,
      threshold: 70,
      decision: "tailoring",
    });
  });

  it("sends a score below the threshold to below_threshold", () => {
    expect(applyScorePolicy({ score: 69, dealBreakers: [] }, 70).decision).toBe("below_threshold");
  });

  it("caps the effective score at 40 when any deal-breaker is present", () => {
    const result = applyScorePolicy({ score: 92, dealBreakers: ["requires TS/SCI clearance"] }, 70);
    expect(result).toEqual({
      effectiveScore: DEAL_BREAKER_CAP,
      capped: true,
      threshold: 70,
      decision: "below_threshold",
    });
  });

  it("does not raise a score that is already under the cap", () => {
    const result = applyScorePolicy({ score: 25, dealBreakers: ["on-site in Berlin"] }, 70);
    expect(result.effectiveScore).toBe(25);
    expect(result.capped).toBe(false);
  });

  it("a deal-breaker loses even against a low threshold", () => {
    expect(applyScorePolicy({ score: 95, dealBreakers: ["x"] }, 50).decision).toBe(
      "below_threshold",
    );
    expect(applyScorePolicy({ score: 95, dealBreakers: ["x"] }, 40).decision).toBe("tailoring");
  });
});
