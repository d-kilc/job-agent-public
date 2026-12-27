import {
  isoDay,
  transition,
  type Application,
  type ApplicationStatus,
  type JobEvaluation,
  type JobId,
  type LlmUsage,
  type ScoreDecision,
  type SearchPreferences,
} from "@job-agent/core";
import { checkBudget, type BudgetCheck } from "@job-agent/llm";
import type { Store } from "@job-agent/store";
import { runFilters } from "../filters/index.ts";
import { silentLogger, type StageLogger } from "../log.ts";
import { scoreOne, type Scorer } from "../evaluate.ts";
import { loadFilterContext } from "./filter-context.ts";
import { loadPosting } from "./posting.ts";

export interface EvaluateStageDeps {
  store: Store;
  preferences: SearchPreferences;
  scorer: Scorer;
  now: () => Date;
  log?: StageLogger;
  /**
   * Hands a job that scored into `tailoring` to the tailor queue. A failure here is logged, not
   * thrown: the application is already `tailoring`, and the next discover run re-enqueues it.
   */
  enqueueTailor?: (jobId: JobId) => Promise<void>;
  budget: {
    /** The daily cap, normally `preferences.spend.dailyLlmBudgetUsd`. */
    limitUsd: number;
    /** What one score call is expected to cost (`estimateCostUsd(SCORE_CALL_ESTIMATE, 1, model)`). */
    plannedCallUsd: number;
  };
}

export interface SpendSnapshot {
  day: string;
  spentUsd: number;
  limitUsd: number;
  /** spent / limit, as a percentage; the LLM budget alarm watches this. */
  usedPercent: number;
}

export type EvaluateStageResult =
  | { outcome: "paused" }
  | { outcome: "missing"; jobId: JobId }
  | { outcome: "stale"; jobId: JobId; status: ApplicationStatus }
  | { outcome: "lost_race"; jobId: JobId }
  | { outcome: "filtered_out"; jobId: JobId; reasons: string[] }
  | { outcome: "budget_exhausted"; jobId: JobId; spend: SpendSnapshot }
  | {
      outcome: "scored";
      jobId: JobId;
      decision: ScoreDecision;
      effectiveScore: number;
      usage: LlmUsage;
      spend: SpendSnapshot;
      budget: BudgetCheck["status"];
    }
  | { outcome: "needs_attention"; jobId: JobId; error: { kind: string; message: string } };

/** Scoring errors that a retry can't fix; anything else is transient and the message is retried. */
export const PERMANENT_SCORE_ERRORS: ReadonlySet<string> = new Set([
  "LlmRefusalError",
  "LlmOutputError",
]);

/** Raised for a transient scoring failure so the queue retries the message (then the DLQ alarms). */
export class ScoreFailedError extends Error {
  readonly jobId: JobId;
  readonly kind: string;

  constructor(jobId: JobId, error: { kind: string; message: string }) {
    super(`scoring ${jobId} failed (${error.kind}): ${error.message}`);
    this.name = "ScoreFailedError";
    this.jobId = jobId;
    this.kind = error.kind;
  }
}

export function spendSnapshot(day: string, spentUsd: number, limitUsd: number): SpendSnapshot {
  return {
    day,
    spentUsd,
    limitUsd,
    usedPercent: limitUsd > 0 ? Math.round((spentUsd / limitUsd) * 1000) / 10 : 100,
  };
}

/**
 * The evaluate stage for one job (docs/pipeline.md#3-evaluate-filter-then-score). Acts only on a
 * `discovered` application; every status write is conditional on that, so a redelivered message
 * is a no-op. Budget exhaustion drops the message without a state change: the application stays
 * `discovered` and the next discover run re-enqueues it.
 */
export async function runEvaluate(
  jobId: JobId,
  deps: EvaluateStageDeps,
): Promise<EvaluateStageResult> {
  const { store } = deps;
  const log = deps.log ?? silentLogger;
  const flags = await store.flags.get();
  if (!flags.pipelineEnabled) {
    log.warn("pipeline paused: evaluate skipped", { jobId });
    return { outcome: "paused" };
  }

  const app = await store.applications.get(jobId);
  const record = await store.jobs.get(jobId);
  if (app === null || record === null) {
    log.error("job or application missing", {
      jobId,
      hasApp: app !== null,
      hasJob: record !== null,
    });
    return { outcome: "missing", jobId };
  }
  if (app.status !== "discovered") {
    log.info("not discovered any more: dropping", { jobId, status: app.status });
    return { outcome: "stale", jobId, status: app.status };
  }

  const now = deps.now();
  const at = now.toISOString();
  const job = await loadPosting(store, record);
  const context = await loadFilterContext(store, job, now);
  const filter = runFilters(job, deps.preferences, context);
  const base: JobEvaluation = {
    jobId,
    title: job.title,
    companyName: job.companyName,
    postingUrl: job.postingUrl,
    filter,
    fit: null,
    policy: null,
    step: null,
    error: null,
  };

  if (!filter.passed) {
    const next: Application = {
      ...transition(app, "filtered_out", { at, actor: "system" }),
      filterReasons: filter.reasons,
    };
    if (!(await store.applications.save(next, "discovered")))
      return { outcome: "lost_race", jobId };
    await store.evaluations.put(base);
    log.info("filtered out", {
      jobId,
      rules: filter.results.filter((r) => !r.passed).map((r) => r.rule),
    });
    return { outcome: "filtered_out", jobId, reasons: filter.reasons };
  }

  const day = isoDay(now);
  const spent = await store.counters.llmSpend(day);
  const check = checkBudget(spent.costUsd, deps.budget.plannedCallUsd, deps.budget.limitUsd);
  if (check.status === "exceeded") {
    const spend = spendSnapshot(day, spent.costUsd, deps.budget.limitUsd);
    log.warn("daily LLM budget exhausted: leaving the job for a later run", { jobId, ...spend });
    return { outcome: "budget_exhausted", jobId, spend };
  }

  const evaluation = await scoreOne(job, filter, deps.preferences, deps.scorer);
  if (evaluation.step !== null) {
    await store.counters.addLlmSpend(day, evaluation.step.usage.costUsd, evaluation.step.attempts);
  }

  if (evaluation.error !== null || evaluation.fit === null || evaluation.policy === null) {
    const error = evaluation.error ?? { kind: "unknown", message: "no score and no error" };
    if (!PERMANENT_SCORE_ERRORS.has(error.kind)) throw new ScoreFailedError(jobId, error);
    const next = transition(app, "needs_attention", { at, actor: "system", reason: error.kind });
    if (!(await store.applications.save(next, "discovered")))
      return { outcome: "lost_race", jobId };
    await store.evaluations.put(evaluation);
    log.warn("scoring failed permanently: needs attention", { jobId, kind: error.kind });
    return { outcome: "needs_attention", jobId, error };
  }

  const scoredAt = deps.now().toISOString();
  const decision = evaluation.policy.decision;
  const scored = transition(app, "scored", { at: scoredAt, actor: "system" });
  const next: Application = {
    ...transition(scored, decision, {
      at: scoredAt,
      actor: "system",
      reason: `score ${evaluation.policy.effectiveScore} vs threshold ${evaluation.policy.threshold}`,
    }),
    fit: evaluation.fit,
  };
  if (!(await store.applications.save(next, "discovered"))) return { outcome: "lost_race", jobId };
  await store.evaluations.put(evaluation);
  if (decision === "tailoring" && deps.enqueueTailor !== undefined) {
    try {
      await deps.enqueueTailor(jobId);
    } catch (error) {
      log.warn("could not enqueue for tailoring; discover will retry", {
        jobId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const total = await store.counters.llmSpend(day);
  const spend = spendSnapshot(day, total.costUsd, deps.budget.limitUsd);
  const budget = checkBudget(total.costUsd, 0, deps.budget.limitUsd).status;
  log.info("scored", {
    jobId,
    decision,
    effectiveScore: evaluation.policy.effectiveScore,
    costUsd: evaluation.step?.usage.costUsd ?? 0,
    ...spend,
  });
  return {
    outcome: "scored",
    jobId,
    decision,
    effectiveScore: evaluation.policy.effectiveScore,
    usage: evaluation.step?.usage ?? {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      costUsd: 0,
    },
    spend,
    budget,
  };
}
