import {
  type Job,
  type Profile,
  type SearchPreferences,
  type EvaluationRun,
} from "@job-agent/core";
import {
  SCORE_CALL_ESTIMATE,
  createClient,
  createScorer,
  estimateCostUsd,
  resolveStepConfig,
  structuredCaller,
  type StepConfig,
} from "@job-agent/llm";
import { evaluateJobs, type FilterContext } from "@job-agent/pipeline";
import { appendLedger } from "./ledger.ts";
import { guardSpend, preflight } from "./llm-run.ts";

export { AUTH_HELP, CONFIRM_ABOVE_USD } from "./llm-run.ts";

export interface ScoringRunOptions {
  root: string;
  command: string;
  jobs: readonly Job[];
  profile: Profile;
  preferences: SearchPreferences;
  config?: Partial<StepConfig>;
  /** Skip the cost confirmation (never the budget check). */
  yes: boolean;
  limit?: number;
  filterContext?: FilterContext;
  source?: string;
  /** The scoring eval scores its whole set; everything else filters first. */
  skipFilters?: boolean;
  now: () => Date;
  log: (line: string) => void;
}

/**
 * The shared "score these jobs" flow: filters, cost estimate, budget guard, confirmation,
 * scoring with progress, and the spend ledger. Returns the run; the caller renders it.
 */
export async function runScoring(options: ScoringRunOptions): Promise<EvaluationRun> {
  const config = resolveStepConfig("score", options.config);
  const now = options.now();

  // Filters are free: run them first so the estimate counts only what will be scored.
  const dry = await evaluateJobs(options.jobs, {
    preferences: options.preferences,
    now: options.now,
    filterContext: options.filterContext,
    skipFilters: options.skipFilters,
    limit: 0,
    source: options.source,
    scorer: () => Promise.reject(new Error("unreachable")),
  });
  const survivors = dry.evaluations.filter((e) => e.filter.passed).length;
  const toScore = options.limit === undefined ? survivors : Math.min(options.limit, survivors);
  const estimate = estimateCostUsd(SCORE_CALL_ESTIMATE, toScore, config.model);
  options.log(
    `${options.jobs.length} jobs: ${dry.filteredOut} filtered out, ${survivors} pass; scoring ${toScore} with ${config.model} at effort ${config.effort}, about $${estimate.toFixed(2)}`,
  );
  if (toScore === 0) return dry;

  await guardSpend({
    root: options.root,
    estimateUsd: estimate,
    budgetUsd: options.preferences.spend.dailyLlmBudgetUsd,
    what: `scoring ${toScore} jobs`,
    yes: options.yes,
    now,
    log: options.log,
  });

  const client = createClient();
  await preflight(client, config.model);
  const scorer = createScorer(
    { call: structuredCaller(client), now: options.now, config: options.config },
    { profile: options.profile, preferences: options.preferences },
  );
  const run = await evaluateJobs(options.jobs, {
    preferences: options.preferences,
    now: options.now,
    filterContext: options.filterContext,
    skipFilters: options.skipFilters,
    limit: options.limit,
    scorer,
    source: options.source,
    onScored: (e, done, total) => {
      const outcome = e.error ? `failed: ${e.error.kind}` : `${e.policy?.effectiveScore ?? "?"}`;
      options.log(`[${done}/${total}] ${outcome}  ${e.title} @ ${e.companyName}`);
    },
  });
  await appendLedger(options.root, {
    at: options.now().toISOString(),
    command: options.command,
    model: config.model,
    calls: run.evaluations.reduce((n, e) => n + (e.step?.attempts ?? (e.error ? 1 : 0)), 0),
    usage: run.usage,
  });
  return run;
}
