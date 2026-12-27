import { PublishCommand, SNSClient } from "@aws-sdk/client-sns";
import { isoDay, type ApplicationStatus } from "@job-agent/core";
import type { StageLogger } from "@job-agent/pipeline";
import { createStore, type Store } from "@job-agent/store";
import type { Context } from "aws-lambda";
import { DigestEnv, readEnv } from "./env.ts";
import {
  METRIC,
  asStageLogger,
  createLogger,
  createMetrics,
  type StageMetrics,
} from "./observability.ts";

export interface DigestCounts {
  readyForReview: number;
  needsAttention: number;
  openQuestions: number;
  approved: number;
  spendTodayUsd: number;
}

export interface DigestHandlerDeps {
  store: Store;
  /** Sends the email through the alert topic. */
  publish: (subject: string, message: string) => Promise<void>;
  webUrl: string | null;
  now: () => Date;
  log: StageLogger;
  metrics: StageMetrics;
}

async function countStatus(store: Store, status: ApplicationStatus): Promise<number> {
  let total = 0;
  let cursor: string | null = null;
  do {
    const page = await store.applications.listByStatus(status, { cursor, limit: 1000 });
    total += page.items.length;
    cursor = page.cursor;
  } while (cursor !== null);
  return total;
}

export async function collectDigest(store: Store, now: Date): Promise<DigestCounts> {
  const [readyForReview, needsAttention, approved, open, spend] = await Promise.all([
    countStatus(store, "ready_for_review"),
    countStatus(store, "needs_attention"),
    countStatus(store, "approved"),
    store.openQuestions.listByStatus("open"),
    store.counters.llmSpend(isoDay(now)),
  ]);
  return {
    readyForReview,
    needsAttention,
    openQuestions: open.length,
    approved,
    spendTodayUsd: spend.costUsd,
  };
}

/** True when there is something for the owner to do. */
export function digestHasWork(counts: DigestCounts): boolean {
  return counts.readyForReview > 0 || counts.needsAttention > 0 || counts.openQuestions > 0;
}

export function renderDigest(counts: DigestCounts, webUrl: string | null): string {
  const link = (path: string) => (webUrl === null ? "" : ` ${webUrl}${path}`);
  return [
    `${String(counts.readyForReview)} application(s) ready for review${link("/review")}`,
    `${String(counts.openQuestions)} open question(s) waiting for an answer${link("/questions")}`,
    `${String(counts.needsAttention)} application(s) need attention${link("/applications?status=needs_attention")}`,
    `${String(counts.approved)} approved, waiting for the runner`,
    `LLM spend today: $${counts.spendTodayUsd.toFixed(2)}`,
  ].join("\n");
}

/**
 * The daily digest (docs/pipeline.md#4-tailor): one email a day listing what waits for you,
 * sent only when something does. Counts only, never content (invariant 5).
 */
export function createDigestHandler(deps: DigestHandlerDeps) {
  return async (): Promise<{ counts: DigestCounts; sent: boolean }> => {
    try {
      const counts = await collectDigest(deps.store, deps.now());
      const sent = digestHasWork(counts);
      if (sent) {
        await deps.publish(
          `job-agent: ${String(counts.readyForReview)} to review, ${String(counts.openQuestions)} question(s), ${String(counts.needsAttention)} need attention`,
          renderDigest(counts, deps.webUrl),
        );
        deps.metrics.count(METRIC.digestSent, 1);
      }
      deps.log.info("digest", { ...counts, sent });
      return { counts, sent };
    } finally {
      deps.metrics.flush();
    }
  };
}

let live: ReturnType<typeof createDigestHandler> | undefined;

export function handler(_event: unknown, context: Context) {
  if (live === undefined) {
    const env = readEnv(DigestEnv, process.env);
    const logger = createLogger("digest");
    logger.addContext(context);
    const store = createStore({
      tableName: env.TABLE_NAME,
      bucket: env.BUCKET_NAME,
      region: env.AWS_REGION,
    });
    const sns = new SNSClient({ region: env.AWS_REGION });
    live = createDigestHandler({
      store,
      publish: async (subject, message) => {
        await sns.send(
          new PublishCommand({ TopicArn: env.ALERT_TOPIC_ARN, Subject: subject, Message: message }),
        );
      },
      webUrl: env.WEB_URL ?? null,
      now: () => new Date(),
      log: asStageLogger(logger),
      metrics: createMetrics("digest"),
    });
  }
  return live();
}
