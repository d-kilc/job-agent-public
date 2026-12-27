import {
  addUsage,
  emptyUsage,
  type EvaluationRun,
  type FitScore,
  type Job,
  type JobEvaluation,
  type LlmStepResult,
  type SearchPreferences,
} from "@job-agent/core";
import { mapWithConcurrency } from "./concurrency.ts";
import { emptyFilterContext, runFilters, type FilterContext } from "./filters/index.ts";
import { applyScorePolicy } from "./score-policy.ts";

/** Scores one job. `packages/llm` provides the real one; tests inject a fake. */
export type Scorer = (job: Job) => Promise<LlmStepResult<FitScore>>;

export const DEFAULT_SCORE_CONCURRENCY = 3;

export interface EvaluateOptions {
  preferences: SearchPreferences;
  scorer: Scorer;
  now: () => Date;
  filterContext?: FilterContext;
  /** Score at most this many of the jobs that pass the filters, in input order. */
  limit?: number;
  concurrency?: number;
  /** Recorded in the run, e.g. the discovery file name. */
  source?: string;
  /** Called after each scoring attempt, for progress output. */
  onScored?: (evaluation: JobEvaluation, done: number, total: number) => void;
  /** Score every job without filtering (the scoring eval, whose set was already filtered). */
  skipFilters?: boolean;
}

const PASSED: JobEvaluation["filter"] = { passed: true, reasons: [], results: [] };

function unscored(job: Job, filter: JobEvaluation["filter"]): JobEvaluation {
  return {
    jobId: job.id,
    title: job.title,
    companyName: job.companyName,
    postingUrl: job.postingUrl,
    filter,
    fit: null,
    policy: null,
    step: null,
    error: null,
  };
}

/** Scores one job that passed the filters; never throws, failures land in `error`. */
export async function scoreOne(
  job: Job,
  filter: JobEvaluation["filter"],
  preferences: SearchPreferences,
  scorer: Scorer,
): Promise<JobEvaluation> {
  const base = unscored(job, filter);
  try {
    const { output, ...step } = await scorer(job);
    const policy = applyScorePolicy(output, preferences.scoring.minScoreToTailor);
    return { ...base, fit: output, policy, step };
  } catch (error) {
    const kind = error instanceof Error ? error.name : "unknown";
    const message = error instanceof Error ? error.message : String(error);
    return { ...base, error: { kind, message } };
  }
}

/**
 * The evaluate stage over a batch of jobs: deterministic filters first, then scoring for the
 * survivors (up to `limit`), then the score policy. Filtered-out jobs are kept in the result with
 * their reasons; jobs beyond the limit are reported as passed-but-unscored.
 */
export async function evaluateJobs(
  jobs: readonly Job[],
  options: EvaluateOptions,
): Promise<EvaluationRun> {
  const startedAt = options.now().toISOString();
  const context = options.filterContext ?? emptyFilterContext(options.now());
  const filtered = jobs.map((job) => ({
    job,
    filter: options.skipFilters === true ? PASSED : runFilters(job, options.preferences, context),
  }));
  const survivors = filtered.filter((f) => f.filter.passed);
  const toScore = options.limit === undefined ? survivors : survivors.slice(0, options.limit);
  const total = toScore.length;
  let done = 0;

  const scored = await mapWithConcurrency(
    toScore,
    options.concurrency ?? DEFAULT_SCORE_CONCURRENCY,
    async ({ job, filter }) => {
      const evaluation = await scoreOne(job, filter, options.preferences, options.scorer);
      done += 1;
      options.onScored?.(evaluation, done, total);
      return evaluation;
    },
  );
  const scoredById = new Map(scored.map((e) => [e.jobId, e]));
  const evaluations = filtered.map(
    ({ job, filter }) => scoredById.get(job.id) ?? unscored(job, filter),
  );

  const usage = scored.reduce(
    (sum, e) => (e.step ? addUsage(sum, e.step.usage) : sum),
    emptyUsage(),
  );
  return {
    startedAt,
    finishedAt: options.now().toISOString(),
    source: options.source ?? null,
    totalJobs: jobs.length,
    filteredOut: filtered.length - survivors.length,
    scored: scored.filter((e) => e.fit !== null).length,
    failed: scored.filter((e) => e.error !== null).length,
    usage,
    evaluations,
  };
}

/** Scored evaluations, best first: effective score, then the model's raw score, then title. */
export function rankEvaluations(evaluations: readonly JobEvaluation[]): JobEvaluation[] {
  return evaluations
    .filter((e) => e.policy !== null && e.fit !== null)
    .sort(
      (a, b) =>
        (b.policy?.effectiveScore ?? 0) - (a.policy?.effectiveScore ?? 0) ||
        (b.fit?.score ?? 0) - (a.fit?.score ?? 0) ||
        a.title.localeCompare(b.title),
    );
}
