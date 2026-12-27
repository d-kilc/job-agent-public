import { describe, expect, it } from "vitest";
import { NOW, makePreferences } from "../__fixtures__/job.ts";
import { autoApprovalDecision, type AutoApprovalInput } from "./auto-approve.ts";

const fit: NonNullable<AutoApprovalInput["fit"]> = {
  score: 90,
  summary: "",
  strengths: [],
  gaps: [],
  dealBreakers: [],
  model: "m",
  scoredAt: NOW.toISOString(),
};
const fidelity: NonNullable<AutoApprovalInput["revision"]["fidelity"]> = {
  passed: true,
  attempt: 1,
  issueCount: 0,
  exaggerated: 0,
  unsupported: 0,
};

function input(overrides: Partial<AutoApprovalInput> = {}): AutoApprovalInput {
  return {
    preferences: makePreferences({
      autonomy: { mode: "auto_submit", autoSubmitMinScore: 85, perCompanyCapPer30Days: 2 },
    }),
    flags: { pipelineEnabled: true, submissionsEnabled: true },
    fit,
    revision: {
      answers: [{ key: "q", value: "Yes", source: "bank", sourceIds: [], ref: "x" }],
      fidelity,
    },
    questionsSource: "api",
    openQuestionCount: 0,
    adapterSuccessRate: 1,
    llmDraftsTrusted: false,
    caps: { dailyRemaining: 3, companyRemaining: 1 },
    ...overrides,
  };
}

describe("autoApprovalDecision", () => {
  it("approves only when every condition holds", () => {
    expect(autoApprovalDecision(input())).toEqual({ approve: true });
  });

  it.each<[string, Partial<AutoApprovalInput>, string]>([
    ["review_all mode", { preferences: makePreferences() }, "mode_review_all"],
    [
      "pipeline paused",
      { flags: { pipelineEnabled: false, submissionsEnabled: true } },
      "pipeline_paused",
    ],
    [
      "kill switch",
      { flags: { pipelineEnabled: true, submissionsEnabled: false } },
      "submissions_disabled",
    ],
    ["no score", { fit: null }, "no_score"],
    ["low score", { fit: { ...fit, score: 84 } }, "score_below_auto_min"],
    ["deal breaker", { fit: { ...fit, dealBreakers: ["clearance"] } }, "deal_breakers"],
    [
      "fidelity failed",
      {
        revision: {
          ...input().revision,
          fidelity: { ...fidelity, passed: false },
        },
      },
      "fidelity_not_passed",
    ],
    ["no fidelity", { revision: { ...input().revision, fidelity: null } }, "fidelity_not_passed"],
    [
      "regenerated",
      {
        revision: { ...input().revision, fidelity: { ...fidelity, attempt: 2 } },
      },
      "fidelity_needed_regeneration",
    ],
    [
      "llm answer",
      {
        revision: {
          ...input().revision,
          answers: [{ key: "q", value: "text", source: "llm", sourceIds: ["a"], ref: null }],
        },
      },
      "llm_answers",
    ],
    [
      "open answer",
      {
        revision: {
          ...input().revision,
          answers: [{ key: "q", value: null, source: "open", sourceIds: [], ref: "h" }],
        },
      },
      "open_answers",
    ],
    ["open question", { openQuestionCount: 1 }, "open_questions"],
    ["unknown form", { questionsSource: null }, "form_unknown"],
    ["no adapter history", { adapterSuccessRate: null }, "adapter_history_missing"],
    ["adapter flaky", { adapterSuccessRate: 0.9 }, "adapter_success_rate_low"],
    ["daily cap", { caps: { dailyRemaining: 0, companyRemaining: 1 } }, "daily_cap_reached"],
    ["company cap", { caps: { dailyRemaining: 1, companyRemaining: 0 } }, "company_cap_reached"],
  ])("declines for %s", (_name, overrides, reason) => {
    expect(autoApprovalDecision(input(overrides))).toEqual({ approve: false, reasons: [reason] });
  });

  it("lets trusted LLM drafts through", () => {
    const withLlm = input({
      revision: {
        ...input().revision,
        answers: [{ key: "q", value: "text", source: "llm", sourceIds: ["a"], ref: null }],
      },
      llmDraftsTrusted: true,
    });
    expect(autoApprovalDecision(withLlm)).toEqual({ approve: true });
  });
});
