import { Logger } from "@aws-lambda-powertools/logger";
import { Metrics, MetricUnit } from "@aws-lambda-powertools/metrics";
import type { StageLogger } from "@job-agent/pipeline";

export const METRICS_NAMESPACE = "JobAgent";
export const SERVICE_NAME = "inbox";

/** Metric names the inbox publishes (namespace JobAgent, stage=inbox), for the console and later charts. */
export const INBOX_METRIC = {
  received: "EmailsReceived",
  refused: "EmailsRefused",
  unmatched: "EmailsUnmatched",
  statusChanges: "EmailStatusChanges",
  suggestions: "EmailSuggestions",
  codesRelayed: "VerificationCodesStored",
  llmCostUsd: "LlmCostUsd",
} as const;

export interface InboxMetrics {
  count(name: string, value?: number): void;
  usd(name: string, value: number): void;
  flush(): void;
}

export function createLogger(): Logger {
  return new Logger({ serviceName: SERVICE_NAME, persistentKeys: { stage: "inbox" } });
}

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

export function createMetrics(): InboxMetrics {
  const metrics = new Metrics({
    namespace: METRICS_NAMESPACE,
    serviceName: SERVICE_NAME,
    defaultDimensions: { stage: "inbox" },
  });
  return {
    count: (name, value = 1) => {
      metrics.addMetric(name, MetricUnit.Count, value);
    },
    usd: (name, value) => {
      metrics.addMetric(name, MetricUnit.NoUnit, value);
    },
    flush: () => {
      metrics.publishStoredMetrics();
    },
  };
}
