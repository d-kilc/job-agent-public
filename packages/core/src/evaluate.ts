import { z } from "zod";
import { FitScore } from "./application.ts";
import { JobId } from "./job.ts";
import { IsoDateTime } from "./primitives.ts";

/** The deterministic filter rules of the evaluate stage (docs/pipeline.md#deterministic-filters). */
export const FilterRuleId = z.enum([
  "title_include",
  "title_exclude",
  "location",
  "employment_type",
  "salary_floor",
  "sponsorship",
  "already_handled",
  "company_cap",
]);
export type FilterRuleId = z.infer<typeof FilterRuleId>;

/** One rule's verdict. `reason` is the human-readable explanation when the rule fails. */
export const FilterResult = z.object({
  rule: FilterRuleId,
  passed: z.boolean(),
  reason: z.string().nullable(),
});
export type FilterResult = z.infer<typeof FilterResult>;

/** Every rule's verdict for one job. `reasons` are the failing rules' explanations, in rule order. */
export const FilterOutcome = z.object({
  passed: z.boolean(),
  reasons: z.array(z.string()),
  results: z.array(FilterResult),
});
export type FilterOutcome = z.infer<typeof FilterOutcome>;

/** What the scoring model returns. Code adds `model` and `scoredAt` to make a `FitScore`. */
export const FitScoreOutput = FitScore.omit({ model: true, scoredAt: true });
export type FitScoreOutput = z.infer<typeof FitScoreOutput>;

/** Token counts and cost of one or more LLM calls, as recorded with every step result. */
export const LlmUsage = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadInputTokens: z.number().int().nonnegative(),
  cacheCreationInputTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
});
export type LlmUsage = z.infer<typeof LlmUsage>;

/** Provenance stored with every LLM step output so it can be traced to the prompt that made it. */
export const LlmStepMeta = z.object({
  /** The model that answered (after any server-side fallback). */
  model: z.string(),
  promptVersion: z.string(),
  usage: LlmUsage,
  /** 1, or 2 when the single "fix your output" retry was needed. */
  attempts: z.number().int().positive(),
  durationMs: z.number().int().nonnegative(),
});
export type LlmStepMeta = z.infer<typeof LlmStepMeta>;

/** Where a scored job goes next. */
export const ScoreDecision = z.enum(["tailoring", "below_threshold"]);
export type ScoreDecision = z.infer<typeof ScoreDecision>;

/** The result of applying the deal-breaker cap and the threshold to a `FitScore` (code, not the model). */
export const ScorePolicyResult = z.object({
  effectiveScore: z.number().int().min(0).max(100),
  /** True when deal-breakers capped the model's score. */
  capped: z.boolean(),
  threshold: z.number().int().min(0).max(100),
  decision: ScoreDecision,
});
export type ScorePolicyResult = z.infer<typeof ScorePolicyResult>;

/** One job's full evaluate-stage record: filters, then (if they passed) the score and the policy verdict. */
export const JobEvaluation = z.object({
  jobId: JobId,
  title: z.string(),
  companyName: z.string(),
  postingUrl: z.url(),
  filter: FilterOutcome,
  fit: FitScore.nullable(),
  policy: ScorePolicyResult.nullable(),
  step: LlmStepMeta.nullable(),
  /** Set when scoring failed (refusal, invalid output, API error); the job then needs a human. */
  error: z.object({ kind: z.string(), message: z.string() }).nullable(),
});
export type JobEvaluation = z.infer<typeof JobEvaluation>;

export const EvaluationRun = z.object({
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime,
  /** The discovery file the jobs came from, when known. */
  source: z.string().nullable(),
  totalJobs: z.number().int().nonnegative(),
  filteredOut: z.number().int().nonnegative(),
  scored: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  usage: LlmUsage,
  evaluations: z.array(JobEvaluation),
});
export type EvaluationRun = z.infer<typeof EvaluationRun>;

/** The owner's label for a posting in the scoring eval set (docs/llm.md#evals). */
export const ScoringEvalLabel = z.enum(["apply", "maybe", "no"]);
export type ScoringEvalLabel = z.infer<typeof ScoringEvalLabel>;

export const ScoringEvalItem = z.object({
  jobId: JobId,
  /** Context so the file can be labelled by reading it; never used by the eval itself. */
  title: z.string(),
  company: z.string(),
  url: z.url(),
  /** null until the owner labels it; unlabelled items are skipped with a warning. */
  label: ScoringEvalLabel.nullable(),
  note: z.string().optional(),
});
export type ScoringEvalItem = z.infer<typeof ScoringEvalItem>;

/** evals/scoring/labels.yaml */
export const ScoringEvalLabels = z.object({
  version: z.literal(1),
  items: z.array(ScoringEvalItem),
});
export type ScoringEvalLabels = z.infer<typeof ScoringEvalLabels>;

/** An LLM step's typed output together with its provenance. */
export type LlmStepResult<T> = LlmStepMeta & { output: T };

export function emptyUsage(): LlmUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    costUsd: 0,
  };
}

export function addUsage(a: LlmUsage, b: LlmUsage): LlmUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadInputTokens: a.cacheReadInputTokens + b.cacheReadInputTokens,
    cacheCreationInputTokens: a.cacheCreationInputTokens + b.cacheCreationInputTokens,
    costUsd: a.costUsd + b.costUsd,
  };
}
