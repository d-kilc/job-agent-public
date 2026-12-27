import { Logger } from "@aws-lambda-powertools/logger";
import { Metrics, MetricUnit } from "@aws-lambda-powertools/metrics";
import type { StageLogger } from "@job-agent/pipeline";

export const METRICS_NAMESPACE = "JobAgent";
export const SERVICE_NAME = "pipeline";

/** Metric names the observability stack alarms on. Keep apps/infra/lib/observability-stack.ts in step. */
export const METRIC = {
  discoverySucceeded: "DiscoverySucceeded",
  jobsNew: "JobsNew",
  jobsClosed: "JobsClosed",
  jobsEnqueued: "JobsEnqueued",
  jobsPending: "JobsPending",
  companiesFailed: "CompaniesFailed",
  jobsFilteredOut: "JobsFilteredOut",
  jobsScored: "JobsScored",
  jobsNeedAttention: "JobsNeedAttention",
  llmCostUsd: "LlmCostUsd",
  llmBudgetUsedPercent: "LlmBudgetUsedPercent",
  llmBudgetExhausted: "LlmBudgetExhausted",
  applicationsReady: "ApplicationsReady",
  applicationsAutoApproved: "ApplicationsAutoApproved",
  openQuestions: "OpenQuestions",
  fidelityRegenerations: "FidelityRegenerations",
  digestSent: "DigestSent",
  leasesExpired: "LeasesExpired",
  approvedWaiting: "ApprovedWaiting",
  runnerStale: "RunnerStale",
} as const;

/** What the handlers record. Powertools EMF in AWS; a recorder in tests. */
export interface StageMetrics {
  count(name: string, value?: number): void;
  percent(name: string, value: number): void;
  /** Dollars, as a plain number. */
  usd(name: string, value: number): void;
  flush(): void;
}

export function createLogger(stage: string): Logger {
  return new Logger({ serviceName: SERVICE_NAME, persistentKeys: { stage } });
}

/** Powertools' logger as the pipeline's `StageLogger`. */
export function asStageLogger(logger: Logger): StageLogger {
  return {
    info: (message, data = {}) => {
      logger.info(message, data);
    },
    warn: (message, data = {}) => {
      logger.warn(message, data);
    },
    error: (message, data = {}) => {
      logger.error(message, data);
    },
  };
}

export function createMetrics(stage: string): StageMetrics {
  const metrics = new Metrics({
    namespace: METRICS_NAMESPACE,
    serviceName: SERVICE_NAME,
    defaultDimensions: { stage },
  });
  return {
    count: (name, value = 1) => {
      metrics.addMetric(name, MetricUnit.Count, value);
    },
    percent: (name, value) => {
      metrics.addMetric(name, MetricUnit.Percent, value);
    },
    usd: (name, value) => {
      metrics.addMetric(name, MetricUnit.NoUnit, value);
    },
    flush: () => {
      metrics.publishStoredMetrics();
    },
  };
}

export function recordingMetrics(): StageMetrics & { recorded: Record<string, number[]> } {
  const recorded: Record<string, number[]> = {};
  const add = (name: string, value: number) => {
    recorded[name] = [...(recorded[name] ?? []), value];
  };
  return {
    recorded,
    count: (name, value = 1) => {
      add(name, value);
    },
    percent: add,
    usd: add,
    flush: () => undefined,
  };
}
