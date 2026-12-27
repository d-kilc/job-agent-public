import { describe, expect, it } from "vitest";
import {
  SCORE_CALL_ESTIMATE,
  checkBudget,
  costUsd,
  estimateCostUsd,
  isKnownModel,
  priceFor,
  usageFrom,
} from "./usage.ts";

describe("costUsd", () => {
  it("prices each token class at the model's rate", () => {
    // 1M of each class on Opus 5.5: 4 + 20 + 0.2 + 5
    expect(
      costUsd(
        {
          inputTokens: 1_000_000,
          outputTokens: 1_000_000,
          cacheReadInputTokens: 1_000_000,
          cacheCreationInputTokens: 1_000_000,
        },
        "claude-opus-5-5",
      ),
    ).toBeCloseTo(29.2, 6);
  });

  it("matches the documented planning figure for a score call", () => {
    // 3.5k in at $4/M + 0.8k out at $20/M = $0.014 + $0.016
    expect(costUsd(SCORE_CALL_ESTIMATE, "claude-opus-5-5")).toBeCloseTo(0.03, 6);
    expect(estimateCostUsd(SCORE_CALL_ESTIMATE, 100, "claude-opus-5-5")).toBeCloseTo(3.0, 6);
  });

  it("assumes Opus 5.5 prices for an unknown model so estimates err high", () => {
    expect(isKnownModel("claude-mystery-9")).toBe(false);
    expect(priceFor("claude-mystery-9")).toEqual(priceFor("claude-opus-5-5"));
  });

  it("usageFrom attaches the cost to the counts", () => {
    const usage = usageFrom(
      {
        inputTokens: 1000,
        outputTokens: 100,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
      "claude-haiku-5-5",
    );
    expect(usage.costUsd).toBeCloseTo(0.00015, 9);
  });
});

describe("checkBudget", () => {
  it("is ok well under the limit, warns past 80%, and refuses past the limit", () => {
    expect(checkBudget(1, 1, 5)).toEqual({ status: "ok", remainingUsd: 4 });
    expect(checkBudget(3, 1, 5)).toEqual({ status: "warn", remainingUsd: 2 });
    expect(checkBudget(4.5, 1, 5)).toEqual({ status: "exceeded", remainingUsd: 0.5 });
    expect(checkBudget(6, 0, 5)).toEqual({ status: "exceeded", remainingUsd: 0 });
  });

  it("allows spending exactly up to the limit", () => {
    expect(checkBudget(4, 1, 5).status).toBe("warn");
    expect(checkBudget(4, 1.01, 5).status).toBe("exceeded");
  });
});
