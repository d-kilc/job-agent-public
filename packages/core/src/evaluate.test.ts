import { describe, expect, it } from "vitest";
import { FitScore } from "./application.ts";
import { FitScoreOutput, ScoringEvalLabels, addUsage, emptyUsage } from "./evaluate.ts";

describe("FitScoreOutput", () => {
  it("is the FitScore without the fields code fills in", () => {
    const output = { score: 80, summary: "s", strengths: [], gaps: [], dealBreakers: [] };
    expect(FitScoreOutput.parse(output)).toEqual(output);
    expect(FitScore.safeParse(output).success).toBe(false);
    expect(
      FitScore.safeParse({ ...output, model: "m", scoredAt: "2026-12-15T00:00:00Z" }).success,
    ).toBe(true);
  });

  it("rejects scores outside 0–100 and non-integers", () => {
    const base = { summary: "s", strengths: [], gaps: [], dealBreakers: [] };
    expect(FitScoreOutput.safeParse({ ...base, score: 101 }).success).toBe(false);
    expect(FitScoreOutput.safeParse({ ...base, score: -1 }).success).toBe(false);
    expect(FitScoreOutput.safeParse({ ...base, score: 70.5 }).success).toBe(false);
  });
});

describe("usage arithmetic", () => {
  it("adds every field", () => {
    const a = {
      inputTokens: 1,
      outputTokens: 2,
      cacheReadInputTokens: 3,
      cacheCreationInputTokens: 4,
      costUsd: 0.5,
    };
    expect(addUsage(emptyUsage(), a)).toEqual(a);
    expect(addUsage(a, a)).toEqual({
      inputTokens: 2,
      outputTokens: 4,
      cacheReadInputTokens: 6,
      cacheCreationInputTokens: 8,
      costUsd: 1,
    });
  });
});

describe("ScoringEvalLabels", () => {
  it("accepts unlabelled items (null) and the three labels", () => {
    const item = {
      jobId: "greenhouse:acme:1",
      title: "T",
      company: "Acme",
      url: "https://example.com/1",
    };
    const parsed = ScoringEvalLabels.safeParse({
      version: 1,
      items: [
        { ...item, label: null },
        { ...item, label: "apply" },
        { ...item, label: "maybe", note: "pay unclear" },
        { ...item, label: "no" },
      ],
    });
    expect(parsed.success).toBe(true);
    expect(
      ScoringEvalLabels.safeParse({ version: 1, items: [{ ...item, label: "yes" }] }).success,
    ).toBe(false);
  });
});
