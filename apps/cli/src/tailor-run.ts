import {
  addUsage,
  emptyUsage,
  type AnswerBank,
  type JobId,
  type LlmUsage,
  type Profile,
  type SearchPreferences,
} from "@job-agent/core";
import { TypstNotFoundError, findTypst } from "@job-agent/documents";
import {
  createClient,
  estimateApplicationCostUsd,
  resolveStepConfig,
  structuredCaller,
} from "@job-agent/llm";
import {
  createRenderer,
  createTailorSteps,
  runTailor,
  type QuestionsFetcher,
  type StageLogger,
  type TailorStageResult,
} from "@job-agent/pipeline";
import type { Store } from "@job-agent/store";
import { appendLedger } from "./ledger.ts";
import { guardSpend, preflight } from "./llm-run.ts";

export interface TailorRunOptions {
  root: string;
  command: string;
  store: Store;
  jobIds: readonly JobId[];
  profile: Profile;
  preferences: SearchPreferences;
  bank: AnswerBank;
  fetchQuestions: QuestionsFetcher;
  /** Skip the cost confirmation (never the budget check). */
  yes: boolean;
  /** An explicit Typst binary; otherwise `findTypst` looks in the usual places. */
  typst?: string;
  /** Called with today's ledger spend before anything runs, so a local store can mirror it. */
  onSpent?: (spentUsd: number) => Promise<void>;
  now: () => Date;
  log: (line: string) => void;
}

export interface TailorRunOutcome {
  startedAt: string;
  model: string;
  results: TailorStageResult[];
  usage: LlmUsage;
  calls: number;
}

/** One line per stage outcome, for progress and the final report. */
export function describeResult(result: TailorStageResult): string {
  switch (result.outcome) {
    case "ready_for_review": {
      const flags = [
        result.fidelity.attempt > 1 ? "regenerated once" : null,
        result.openQuestions > 0 ? `${String(result.openQuestions)} open question(s)` : null,
        result.llmAnswers > 0 ? `${String(result.llmAnswers)} LLM answer(s)` : null,
        result.autoApproved ? "auto-approved" : null,
      ].filter((f) => f !== null);
      return `ready for review (rev ${String(result.rev)}, $${result.usage.costUsd.toFixed(2)}${flags.length > 0 ? `; ${flags.join(", ")}` : ""})`;
    }
    case "needs_attention":
      return `needs attention: ${result.reason}${result.rev === null ? "" : ` (rev ${String(result.rev)} kept for inspection)`}, $${result.usage.costUsd.toFixed(2)}`;
    case "budget_exhausted":
      return `skipped: the daily LLM budget is spent (${result.spend.usedPercent.toFixed(0)}% used)`;
    case "paused":
      return "skipped: the pipeline is paused";
    case "missing":
      return "skipped: no such application";
    case "stale":
      return `skipped: the application is ${result.status}, not tailoring`;
    case "lost_race":
      return "skipped: another run got there first";
  }
}

function stageLogger(log: (line: string) => void): StageLogger {
  const line = (level: string) => (message: string, data?: Record<string, unknown>) => {
    log(`${level}: ${message}${data === undefined ? "" : ` ${JSON.stringify(data)}`}`);
  };
  return { info: () => undefined, warn: line("warning"), error: line("error") };
}

/**
 * The shared "tailor these applications" flow: the estimate and budget guard, the credential
 * preflight, the real steps and renderer against whatever store the caller passes (the cloud
 * for `ja tailor`, memory for `ja eval tailor`), and the spend ledger.
 */
export async function runTailoring(options: TailorRunOptions): Promise<TailorRunOutcome> {
  const startedAt = options.now();
  const config = resolveStepConfig("tailor-resume");
  const plannedUsd = estimateApplicationCostUsd(config.model);
  const estimate = plannedUsd * options.jobIds.length;
  options.log(
    `tailoring ${String(options.jobIds.length)} application(s) with ${config.model}: about $${estimate.toFixed(2)} ($${plannedUsd.toFixed(2)} each, regeneration included)`,
  );
  const typst = findTypst({ explicit: options.typst ?? null, cwd: options.root });
  if (typst === null) throw new TypstNotFoundError();

  const spent = await guardSpend({
    root: options.root,
    estimateUsd: estimate,
    budgetUsd: options.preferences.spend.dailyLlmBudgetUsd,
    what: `tailoring ${String(options.jobIds.length)} application(s)`,
    yes: options.yes,
    now: startedAt,
    log: options.log,
  });
  await options.onSpent?.(spent);

  const client = createClient();
  await preflight(client, config.model);
  const steps = createTailorSteps(structuredCaller(client), options.now);
  const render = createRenderer(options.now, { typst });
  const log = stageLogger(options.log);

  const results: TailorStageResult[] = [];
  let usage = emptyUsage();
  let calls = 0;
  for (const [index, jobId] of options.jobIds.entries()) {
    const result = await runTailor(jobId, {
      store: options.store,
      profile: options.profile,
      preferences: options.preferences,
      bank: options.bank,
      fetchQuestions: options.fetchQuestions,
      steps,
      render,
      now: options.now,
      log,
      budget: { limitUsd: options.preferences.spend.dailyLlmBudgetUsd, plannedUsd },
    });
    results.push(result);
    if (result.outcome === "ready_for_review" || result.outcome === "needs_attention") {
      usage = addUsage(usage, result.usage);
      if (result.rev !== null) {
        const revision = await options.store.revisions.get(jobId, result.rev);
        calls += Object.values(revision?.steps ?? {}).reduce((n, step) => n + step.attempts, 0);
      }
    }
    options.log(
      `[${String(index + 1)}/${String(options.jobIds.length)}] ${jobId}: ${describeResult(result)}`,
    );
  }
  if (usage.costUsd > 0 || calls > 0) {
    await appendLedger(options.root, {
      at: options.now().toISOString(),
      command: options.command,
      model: config.model,
      calls,
      usage,
    });
  }
  return { startedAt: startedAt.toISOString(), model: config.model, results, usage, calls };
}
