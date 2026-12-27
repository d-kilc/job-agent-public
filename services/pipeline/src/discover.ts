import { SQSClient } from "@aws-sdk/client-sqs";
import { discoverAll } from "@job-agent/ats";
import type { Company, JobId } from "@job-agent/core";
import {
  runDiscover,
  type DiscoverFn,
  type DiscoverStageResult,
  type StageLogger,
} from "@job-agent/pipeline";
import { createConfigLoader, createStore, type ConfigLoader, type Store } from "@job-agent/store";
import type { Context } from "aws-lambda";
import { DiscoverEnv, readEnv } from "./env.ts";
import {
  METRIC,
  asStageLogger,
  createLogger,
  createMetrics,
  type StageMetrics,
} from "./observability.ts";
import { createEnqueuer } from "./sqs.ts";

export interface DiscoverHandlerDeps {
  store: Store;
  config: ConfigLoader;
  discover: DiscoverFn;
  enqueue: (jobIds: readonly JobId[]) => Promise<void>;
  /** Re-enqueues `tailoring` applications that waited too long (docs/pipeline.md#4-tailor). */
  enqueueTailor?: (jobIds: readonly JobId[]) => Promise<void>;
  now: () => Date;
  log: StageLogger;
  metrics: StageMetrics;
  enqueueCap?: number;
}

/** The discover stage as a Lambda: load companies, run the stage, publish metrics. */
export function createDiscoverHandler(deps: DiscoverHandlerDeps) {
  return async (): Promise<DiscoverStageResult> => {
    const { metrics } = deps;
    try {
      const { value } = await deps.config.load("companies");
      const companies: Company[] = value.companies.filter((company) => company.enabled);
      const result = await runDiscover(companies, {
        store: deps.store,
        discover: deps.discover,
        enqueue: deps.enqueue,
        enqueueTailor: deps.enqueueTailor,
        now: deps.now,
        log: deps.log,
        enqueueCap: deps.enqueueCap,
      });
      if (result.status === "ran") {
        metrics.count(METRIC.discoverySucceeded, 1);
        metrics.count(METRIC.jobsNew, result.run.newCount);
        metrics.count(METRIC.jobsClosed, result.run.closedCount);
        metrics.count(METRIC.jobsEnqueued, result.run.enqueuedCount);
        metrics.count(METRIC.jobsPending, result.run.pendingCount);
        metrics.count(METRIC.companiesFailed, result.run.failedCompanies);
      }
      return result;
    } finally {
      metrics.flush();
    }
  };
}

let live: ReturnType<typeof createDiscoverHandler> | undefined;

/** Lambda entry point. Dependencies are built once per container. */
export function handler(_event: unknown, context: Context): Promise<DiscoverStageResult> {
  if (live === undefined) {
    const env = readEnv(DiscoverEnv, process.env);
    const logger = createLogger("discover");
    logger.addContext(context);
    const store = createStore({
      tableName: env.TABLE_NAME,
      bucket: env.BUCKET_NAME,
      region: env.AWS_REGION,
    });
    const now = () => new Date();
    const sqs = new SQSClient({ region: env.AWS_REGION });
    live = createDiscoverHandler({
      store,
      config: createConfigLoader(store.objects),
      discover: (companies, onCompany) => discoverAll(companies, { fetch, now }, { onCompany }),
      enqueue: createEnqueuer(sqs, env.EVALUATE_QUEUE_URL),
      enqueueTailor: createEnqueuer(sqs, env.TAILOR_QUEUE_URL),
      now,
      log: asStageLogger(logger),
      metrics: createMetrics("discover"),
      enqueueCap: env.ENQUEUE_CAP,
    });
  }
  return live();
}
