import type {
  DocumentRevision,
  FitScore,
  Flags,
  FormQuestionsSource,
  SearchPreferences,
} from "@job-agent/core";
import { llmAnswerCount } from "@job-agent/core";

/** The ATS adapter must have submitted at least this share of its last attempts (docs/pipeline.md#auto-approval-policy-autonomy-level-2). */
export const AUTO_APPROVAL_MIN_ADAPTER_SUCCESS = 0.95;

export interface AutoApprovalInput {
  preferences: Pick<SearchPreferences, "autonomy">;
  flags: Pick<Flags, "pipelineEnabled" | "submissionsEnabled">;
  fit: FitScore | null;
  revision: Pick<DocumentRevision, "answers" | "fidelity">;
  /** Where the form questions came from; null when none are known (a guessed form). */
  questionsSource: FormQuestionsSource | null;
  openQuestionCount: number;
  /**
   * The adapter's success rate over its last 20 attempts, or null when there is no history yet
   * (M7 records attempts; until then the policy never approves).
   */
  adapterSuccessRate: number | null;
  /**
   * Whether LLM-drafted free text may pass. Stays false until the owner has approved at least
   * 10 similar drafts unedited (tracked per question category from M7's review history).
   */
  llmDraftsTrusted: boolean;
  caps: { dailyRemaining: number; companyRemaining: number };
}

export type AutoApprovalDecision = { approve: true } | { approve: false; reasons: string[] };

/**
 * The auto-approval policy: a pure function that approves only when every condition holds. The
 * tailor stage applies it after `ready_for_review` with `actor: auto_policy`; anything it
 * declines waits for the owner. Each reason is a short machine-readable token.
 */
export function autoApprovalDecision(input: AutoApprovalInput): AutoApprovalDecision {
  const reasons: string[] = [];
  const { autonomy } = input.preferences;
  if (autonomy.mode !== "auto_submit") reasons.push("mode_review_all");
  if (!input.flags.pipelineEnabled) reasons.push("pipeline_paused");
  if (!input.flags.submissionsEnabled) reasons.push("submissions_disabled");

  if (input.fit === null) reasons.push("no_score");
  else {
    if (input.fit.score < autonomy.autoSubmitMinScore) reasons.push("score_below_auto_min");
    if (input.fit.dealBreakers.length > 0) reasons.push("deal_breakers");
  }

  const fidelity = input.revision.fidelity;
  if (fidelity?.passed !== true) reasons.push("fidelity_not_passed");
  else if (fidelity.attempt !== 1) reasons.push("fidelity_needed_regeneration");

  if (llmAnswerCount(input.revision) > 0 && !input.llmDraftsTrusted) reasons.push("llm_answers");
  if (input.revision.answers.some((a) => a.source === "open")) reasons.push("open_answers");
  if (input.openQuestionCount > 0) reasons.push("open_questions");
  if (input.questionsSource === null) reasons.push("form_unknown");

  if (input.adapterSuccessRate === null) reasons.push("adapter_history_missing");
  else if (input.adapterSuccessRate < AUTO_APPROVAL_MIN_ADAPTER_SUCCESS) {
    reasons.push("adapter_success_rate_low");
  }

  if (input.caps.dailyRemaining <= 0) reasons.push("daily_cap_reached");
  if (input.caps.companyRemaining <= 0) reasons.push("company_cap_reached");

  return reasons.length === 0 ? { approve: true } : { approve: false, reasons };
}
