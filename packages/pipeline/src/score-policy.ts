import type { FitScoreOutput, ScorePolicyResult } from "@job-agent/core";

/** A deal-breaker caps the effective score here, whatever the model said (docs/pipeline.md#scoring). */
export const DEAL_BREAKER_CAP = 40;

/**
 * Code, not the model, applies policy: deal-breakers cap the score at 40, and the threshold
 * (`scoring.minScoreToTailor`) decides between tailoring and below_threshold.
 */
export function applyScorePolicy(
  fit: Pick<FitScoreOutput, "score" | "dealBreakers">,
  minScoreToTailor: number,
): ScorePolicyResult {
  const capped = fit.dealBreakers.length > 0 && fit.score > DEAL_BREAKER_CAP;
  const effectiveScore = capped ? DEAL_BREAKER_CAP : fit.score;
  return {
    effectiveScore,
    capped,
    threshold: minScoreToTailor,
    decision: effectiveScore >= minScoreToTailor ? "tailoring" : "below_threshold",
  };
}
