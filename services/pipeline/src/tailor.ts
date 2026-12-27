import { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import type { JobId } from "@job-agent/core";
import {
  createClient,
  estimateApplicationCostUsd,
  resolveStepConfig,
  structuredCaller,
} from "@job-agent/llm";
import {
  createQuestionsFetcher,
  createRenderer,
  createTailorSteps,
  runTailor,
  type DocumentRenderer,
  type QuestionsFetcher,
  type StageLogger,
  type TailorStageResult,
  type TailorSteps,
} from "@job-agent/pipeline";
import { createConfigLoader, createStore, type ConfigLoader, type Store } from "@job-agent/store";
import type { Context, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { TailorEnv, readEnv } from "./env.ts";
import {
  METRIC,
  asStageLogger,
  createLogger,
  createMetrics,
  type StageMetrics,
} from "./observability.ts";
import { createSecretReader } from "./secrets.ts";
import { parseJobMessage } from "./sqs.ts";

export interface TailorHandlerDeps {
  store: Store;
  config: ConfigLoader;
  steps: TailorSteps;
  fetchQuestions: QuestionsFetcher;
  render: DocumentRenderer;
  /** Expected cost of one application end to end, for the budget guard. */
  plannedUsd: number;
  now: () => Date;
  log: StageLogger;
  metrics: StageMetrics;
}

function recordOutcome(metrics: StageMetrics, result: TailorStageResult): void {
  switch (result.outcome) {
    case "ready_for_review":
      metrics.count(METRIC.applicationsReady, 1);
      metrics.count(METRIC.openQuestions, result.openQuestions);
      if (result.autoApproved) metrics.count(METRIC.applicationsAutoApproved, 1);
      if (result.fidelity.attempt > 1) metrics.count(METRIC.fidelityRegenerations, 1);
      metrics.usd(METRIC.llmCostUsd, result.usage.costUsd);
      metrics.percent(METRIC.llmBudgetUsedPercent, result.spend.usedPercent);
      return;
    case "needs_attention":
      metrics.count(METRIC.jobsNeedAttention, 1);
      metrics.usd(METRIC.llmCostUsd, result.usage.costUsd);
      return;
    case "budget_exhausted":
      metrics.count(METRIC.llmBudgetExhausted, 1);
      metrics.percent(METRIC.llmBudgetUsedPercent, result.spend.usedPercent);
      return;
    case "paused":
    case "missing":
    case "stale":
    case "lost_race":
      return;
  }
}

/**
 * The tailor stage as an SQS consumer (batch size 1). A transient failure is reported as a batch
 * item failure so the message is retried, then dead-lettered; every other outcome consumes it.
 */
export function createTailorHandler(deps: TailorHandlerDeps) {
  return async (event: SQSEvent): Promise<SQSBatchResponse> => {
    const failures: SQSBatchResponse["batchItemFailures"] = [];
    try {
      for (const record of event.Records) {
        let jobId: JobId;
        try {
          jobId = parseJobMessage(record.body).jobId;
        } catch {
          deps.log.error("dropping malformed tailor message", { messageId: record.messageId });
          continue;
        }
        try {
          const [profile, preferences, answers] = await Promise.all([
            deps.config.load("profile"),
            deps.config.load("preferences"),
            deps.config.load("answers"),
          ]);
          const result = await runTailor(jobId, {
            store: deps.store,
            profile: profile.value,
            preferences: preferences.value,
            bank: answers.value,
            fetchQuestions: deps.fetchQuestions,
            steps: deps.steps,
            render: deps.render,
            now: deps.now,
            log: deps.log,
            budget: {
              limitUsd: preferences.value.spend.dailyLlmBudgetUsd,
              plannedUsd: deps.plannedUsd,
            },
          });
          recordOutcome(deps.metrics, result);
        } catch (error) {
          deps.log.error("tailor failed; the message will be retried", {
            jobId,
            messageId: record.messageId,
            kind: error instanceof Error ? error.name : "unknown",
            error: error instanceof Error ? error.message : String(error),
          });
          failures.push({ itemIdentifier: record.messageId });
        }
      }
    } finally {
      deps.metrics.flush();
    }
    return { batchItemFailures: failures };
  };
}

let live: ReturnType<typeof createTailorHandler> | undefined;

/** Lambda entry point. The Anthropic key is read from Secrets Manager once per container. */
export async function handler(event: SQSEvent, context: Context): Promise<SQSBatchResponse> {
  if (live === undefined) {
    const env = readEnv(TailorEnv, process.env);
    const logger = createLogger("tailor");
    logger.addContext(context);
    const store = createStore({
      tableName: env.TABLE_NAME,
      bucket: env.BUCKET_NAME,
      region: env.AWS_REGION,
    });
    const readSecret = createSecretReader(new SecretsManagerClient({ region: env.AWS_REGION }));
    const apiKey = await readSecret(env.ANTHROPIC_KEY_SECRET);
    const now = () => new Date();
    const call = structuredCaller(createClient({ apiKey }));
    const config = createConfigLoader(store.objects);
    live = createTailorHandler({
      store,
      config,
      steps: createTailorSteps(call, now),
      fetchQuestions: createQuestionsFetcher(config, { fetch }),
      render: createRenderer(now, {
        ...(env.TYPST_PATH === undefined ? {} : { typst: env.TYPST_PATH }),
        ...(env.JA_TEMPLATES_DIR === undefined ? {} : { templatesDir: env.JA_TEMPLATES_DIR }),
      }),
      plannedUsd: estimateApplicationCostUsd(resolveStepConfig("tailor-resume").model),
      now,
      log: asStageLogger(logger),
      metrics: createMetrics("tailor"),
    });
  }
  return live(event);
}
