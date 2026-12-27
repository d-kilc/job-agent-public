import { sweepLeases, type StageLogger, type SweepResult } from "@job-agent/pipeline";
import { createStore, type Store } from "@job-agent/store";
import type { Context } from "aws-lambda";
import { SweeperEnv, readEnv } from "./env.ts";
import {
  METRIC,
  asStageLogger,
  createLogger,
  createMetrics,
  type StageMetrics,
} from "./observability.ts";

export interface SweeperHandlerDeps {
  store: Store;
  now: () => Date;
  log: StageLogger;
  metrics: StageMetrics;
}

/**
 * The lease sweeper (docs/pipeline.md#7-sweeper): every 15 minutes, any `submitting` application
 * whose lease ran out without a result goes to `needs_attention` (never back to `approved`:
 * invariant 2), and the stale-runner signal is published while approved work waits.
 */
export function createSweeperHandler(deps: SweeperHandlerDeps) {
  return async (): Promise<SweepResult> => {
    try {
      const result = await sweepLeases(deps);
      deps.metrics.count(METRIC.leasesExpired, result.expired.length);
      deps.metrics.count(METRIC.approvedWaiting, result.approvedWaiting);
      deps.metrics.count(METRIC.runnerStale, result.runnerStale ? 1 : 0);
      deps.log.info("sweep", {
        expired: result.expired.length,
        approvedWaiting: result.approvedWaiting,
        runnerStale: result.runnerStale,
      });
      return result;
    } finally {
      deps.metrics.flush();
    }
  };
}

let live: ReturnType<typeof createSweeperHandler> | undefined;

export function handler(_event: unknown, context: Context) {
  if (live === undefined) {
    const env = readEnv(SweeperEnv, process.env);
    const logger = createLogger("sweeper");
    logger.addContext(context);
    live = createSweeperHandler({
      store: createStore({
        tableName: env.TABLE_NAME,
        bucket: env.BUCKET_NAME,
        region: env.AWS_REGION,
      }),
      now: () => new Date(),
      log: asStageLogger(logger),
      metrics: createMetrics("sweeper"),
    });
  }
  return live();
}
