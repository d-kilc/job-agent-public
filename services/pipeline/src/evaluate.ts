import { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { SQSClient } from "@aws-sdk/client-sqs";
import type { JobId, Profile, SearchPreferences } from "@job-agent/core";
import {
  SCORE_CALL_ESTIMATE,
  createClient,
  createScorer,
  estimateCostUsd,
  resolveStepConfig,
  structuredCaller,
} from "@job-agent/llm";
import {
  runEvaluate,
  type EvaluateStageResult,
  type Scorer,
  type StageLogger,
} from "@job-agent/pipeline";
import { createConfigLoader, createStore, type ConfigLoader, type Store } from "@job-agent/store";
import type { Context, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { EvaluateEnv, readEnv } from "./env.ts";
import {
  METRIC,
  asStageLogger,
  createLogger,
  createMetrics,
  type StageMetrics,
} from "./observability.ts";
import { createSecretReader } from "./secrets.ts";
import { createEnqueuer, parseJobMessage } from "./sqs.ts";

/** Builds the scorer for the current profile and preferences; the handler caches it per ETag pair. */
export type ScorerFactory = (profile: Profile, preferences: SearchPreferences) => Scorer;

export interface EvaluateHandlerDeps {
  store: Store;
  config: ConfigLoader;
  makeScorer: ScorerFactory;
  /** Hands a job that scored into `tailoring` to the tailor queue. */
  enqueueTailor: (jobId: JobId) => Promise<void>;
  /** Expected cost of one score call, for the budget guard. */
  plannedCallUsd: number;
  now: () => Date;
  log: StageLogger;
  metrics: StageMetrics;
}

function recordOutcome(metrics: StageMetrics, result: EvaluateStageResult): void {
  switch (result.outcome) {
    case "filtered_out":
      metrics.count(METRIC.jobsFilteredOut, 1);
      return;
    case "scored":
      metrics.count(METRIC.jobsScored, 1);
      metrics.usd(METRIC.llmCostUsd, result.usage.costUsd);
      metrics.percent(METRIC.llmBudgetUsedPercent, result.spend.usedPercent);
      return;
    case "budget_exhausted":
      metrics.count(METRIC.llmBudgetExhausted, 1);
      metrics.percent(METRIC.llmBudgetUsedPercent, result.spend.usedPercent);
      return;
    case "needs_attention":
      metrics.count(METRIC.jobsNeedAttention, 1);
      return;
    case "paused":
    case "missing":
    case "stale":
    case "lost_race":
      return;
  }
}

/**
 * The evaluate stage as an SQS consumer. Each record is one job id; a record whose evaluation
 * throws is reported as a batch item failure so only it is retried (and reaches the DLQ after
 * `maxReceiveCount`). Every other outcome consumes the message.
 */
export function createEvaluateHandler(deps: EvaluateHandlerDeps) {
  let cached: { key: string; scorer: Scorer } | undefined;

  async function scorerFor(): Promise<{
    scorer: Scorer;
    preferences: SearchPreferences;
  }> {
    const [profile, preferences] = await Promise.all([
      deps.config.load("profile"),
      deps.config.load("preferences"),
    ]);
    const key = `${profile.etag}|${preferences.etag}`;
    if (cached?.key !== key) {
      cached = { key, scorer: deps.makeScorer(profile.value, preferences.value) };
    }
    return { scorer: cached.scorer, preferences: preferences.value };
  }

  return async (event: SQSEvent): Promise<SQSBatchResponse> => {
    const failures: SQSBatchResponse["batchItemFailures"] = [];
    try {
      for (const record of event.Records) {
        let jobId: JobId;
        try {
          jobId = parseJobMessage(record.body).jobId;
        } catch {
          // A malformed message can never succeed: log its id (never its body) and let it go
          // rather than poison the queue.
          deps.log.error("dropping malformed evaluate message", { messageId: record.messageId });
          continue;
        }
        try {
          const { scorer, preferences } = await scorerFor();
          const result = await runEvaluate(jobId, {
            store: deps.store,
            preferences,
            scorer,
            now: deps.now,
            log: deps.log,
            enqueueTailor: deps.enqueueTailor,
            budget: {
              limitUsd: preferences.spend.dailyLlmBudgetUsd,
              plannedCallUsd: deps.plannedCallUsd,
            },
          });
          recordOutcome(deps.metrics, result);
        } catch (error) {
          deps.log.error("evaluate failed; the message will be retried", {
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

let live: ReturnType<typeof createEvaluateHandler> | undefined;

/** Lambda entry point. The Anthropic key is read from Secrets Manager once per container. */
export async function handler(event: SQSEvent, context: Context): Promise<SQSBatchResponse> {
  if (live === undefined) {
    const env = readEnv(EvaluateEnv, process.env);
    const logger = createLogger("evaluate");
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
    const config = resolveStepConfig("score");
    const enqueueTailor = createEnqueuer(
      new SQSClient({ region: env.AWS_REGION }),
      env.TAILOR_QUEUE_URL,
    );
    live = createEvaluateHandler({
      store,
      config: createConfigLoader(store.objects),
      makeScorer: (profile, preferences) => createScorer({ call, now }, { profile, preferences }),
      enqueueTailor: (jobId) => enqueueTailor([jobId]),
      plannedCallUsd: estimateCostUsd(SCORE_CALL_ESTIMATE, 1, config.model),
      now,
      log: asStageLogger(logger),
      metrics: createMetrics("evaluate"),
    });
  }
  return live(event);
}
