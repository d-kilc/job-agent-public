import {
  emptyUsage,
  type DocumentRevision,
  type FidelitySummary,
  type JobId,
} from "@job-agent/core";
import type { TailorStageResult } from "@job-agent/pipeline";
import { describe, expect, it } from "vitest";
import {
  renderTailorEval,
  summarizeTailorEval,
  type TailorEvalItem,
} from "./eval-tailor-report.ts";

const JOB_ID = "greenhouse:acme:1" as JobId;
const usage = { ...emptyUsage(), costUsd: 0.4 };
const clean: FidelitySummary = {
  passed: true,
  attempt: 1,
  issueCount: 0,
  exaggerated: 0,
  unsupported: 0,
};

function ready(
  overrides: Partial<Extract<TailorStageResult, { outcome: "ready_for_review" }>> = {},
): TailorStageResult {
  return {
    outcome: "ready_for_review",
    jobId: JOB_ID,
    rev: 1,
    usage,
    spend: { day: "2026-12-16", spentUsd: 0.4, limitUsd: 10, usedPercent: 4 },
    fidelity: clean,
    openQuestions: 0,
    llmAnswers: 0,
    autoApproved: false,
    autoApprovalReasons: [],
    ...overrides,
  };
}

function item(result: TailorStageResult, resumePages: number | null = 1): TailorEvalItem {
  return {
    jobId: JOB_ID,
    title: "Engineer",
    companyName: "Acme",
    result,
    revision: resumePages === null ? null : ({ rev: 1, resumePages } as DocumentRevision),
  };
}

describe("summarizeTailorEval", () => {
  it("counts outcomes, regenerations, violations in review and page overruns", () => {
    const summary = summarizeTailorEval(
      [
        item(ready()),
        item(ready({ fidelity: { ...clean, attempt: 2 } })),
        item(ready({ fidelity: { ...clean, passed: false, attempt: 2, issueCount: 2 } })),
        item(ready({ openQuestions: 1, llmAnswers: 2 }), 2),
        item({
          outcome: "needs_attention",
          jobId: JOB_ID,
          reason: "fidelity_failed",
          rev: 1,
          usage,
        }),
        item(
          { outcome: "needs_attention", jobId: JOB_ID, reason: "refusal", rev: null, usage },
          null,
        ),
        item({ outcome: "paused" }, null),
      ],
      1,
    );
    expect(summary).toEqual({
      total: 7,
      ready: 4,
      fidelityFailed: 1,
      errors: 2,
      regenerated: 2,
      violationsReachingReview: 1,
      overPageLimit: 1,
      openQuestions: 1,
      llmAnswers: 2,
      costUsd: expect.closeTo(2.4, 5) as number,
    });
  });
});

describe("renderTailorEval", () => {
  it("passes when nothing bad reached review", () => {
    const text = renderTailorEval([item(ready()), item(ready(), 1)], 1);
    expect(text).toContain("Engineer @ Acme");
    expect(text).toContain("2 of 2 ready for review");
    expect(text).toContain("PASS");
  });

  it("fails on a violation in review or a resume over the page limit", () => {
    expect(renderTailorEval([item(ready(), 2)], 1)).toContain(
      "FAIL: 0 violation(s) reached review, 1 over the page limit",
    );
    expect(
      renderTailorEval(
        [item(ready({ fidelity: { ...clean, passed: false, attempt: 2, issueCount: 1 } }))],
        1,
      ),
    ).toContain("FAIL: 1 violation(s) reached review");
  });
});
