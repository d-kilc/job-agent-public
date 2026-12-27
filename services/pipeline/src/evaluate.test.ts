import type { FitScore, LlmStepResult } from "@job-agent/core";
import { recordingLogger, type Scorer } from "@job-agent/pipeline";
import { createConfigLoader, createMemoryStore } from "@job-agent/store";
import type { SQSEvent, SQSRecord } from "aws-lambda";
import { describe, expect, it } from "vitest";
import { seedConfig } from "./__fixtures__/config.ts";
import { NOW, makeJob, seedDiscovered } from "./__fixtures__/job.ts";
import { createEvaluateHandler } from "./evaluate.ts";
import { METRIC, recordingMetrics } from "./observability.ts";

function record(body: string, messageId = "m1"): SQSRecord {
  return {
    messageId,
    receiptHandle: "rh",
    body,
    attributes: {
      ApproximateReceiveCount: "1",
      SentTimestamp: "0",
      SenderId: "s",
      ApproximateFirstReceiveTimestamp: "0",
    },
    messageAttributes: {},
    md5OfBody: "",
    eventSource: "aws:sqs",
    eventSourceARN: "arn:aws:sqs:us-east-1:123456789012:evaluate",
    awsRegion: "us-east-1",
  };
}

function event(...records: SQSRecord[]): SQSEvent {
  return { Records: records };
}

function fakeScorer(result: number | Error): Scorer {
  return () => {
    if (result instanceof Error) return Promise.reject(result);
    const out: LlmStepResult<FitScore> = {
      output: {
        score: result,
        summary: "s",
        strengths: [],
        gaps: [],
        dealBreakers: [],
        model: "fake",
        scoredAt: NOW.toISOString(),
      },
      model: "fake",
      promptVersion: "score/test",
      usage: {
        inputTokens: 1,
        outputTokens: 1,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        costUsd: 0.02,
      },
      attempts: 1,
      durationMs: 1,
    };
    return Promise.resolve(out);
  };
}

async function harness(scorer: Scorer) {
  const store = createMemoryStore();
  await seedConfig(store.objects);
  await seedDiscovered(store);
  const metrics = recordingMetrics();
  let scorersBuilt = 0;
  const tailorQueue: string[] = [];
  const handler = createEvaluateHandler({
    store,
    config: createConfigLoader(store.objects),
    makeScorer: () => {
      scorersBuilt += 1;
      return scorer;
    },
    enqueueTailor: (jobId) => {
      tailorQueue.push(jobId);
      return Promise.resolve();
    },
    plannedCallUsd: 0.03,
    now: () => NOW,
    log: recordingLogger(),
    metrics,
  });
  return { store, metrics, handler, tailorQueue, built: () => scorersBuilt };
}

const body = JSON.stringify({ jobId: "greenhouse:acme:1001" });

describe("evaluate handler", () => {
  it("scores a discovered job with the pushed profile and preferences and reports spend", async () => {
    const { store, metrics, handler, tailorQueue } = await harness(fakeScorer(90));
    expect(await handler(event(record(body)))).toEqual({ batchItemFailures: [] });
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("tailoring");
    expect(tailorQueue).toEqual(["greenhouse:acme:1001"]);
    expect(metrics.recorded).toMatchObject({
      [METRIC.jobsScored]: [1],
      [METRIC.llmCostUsd]: [0.02],
      [METRIC.llmBudgetUsedPercent]: [0.4],
    });
  });

  it("builds the scorer once per container while the config is unchanged", async () => {
    const { store, handler, built } = await harness(fakeScorer(90));
    await handler(event(record(body)));
    await seedDiscovered(store, makeJob({ id: "greenhouse:acme:2", externalId: "2" }));
    await handler(event(record(JSON.stringify({ jobId: "greenhouse:acme:2" }), "m2")));
    expect(built()).toBe(1);
  });

  it("reports a transient failure as a batch item failure so only that message is retried", async () => {
    const transient = Object.assign(new Error("overloaded"), { name: "APIConnectionError" });
    const { store, handler } = await harness(fakeScorer(transient));
    expect(await handler(event(record(body, "m-fail")))).toEqual({
      batchItemFailures: [{ itemIdentifier: "m-fail" }],
    });
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("discovered");
  });

  it("drops a malformed message instead of poisoning the queue", async () => {
    const { handler } = await harness(fakeScorer(90));
    expect(await handler(event(record("not json", "bad"), record(body)))).toEqual({
      batchItemFailures: [],
    });
  });

  it("stops at the daily budget and counts it", async () => {
    const { store, metrics, handler } = await harness(fakeScorer(90));
    // $4.99 spent: the next estimated call would cross $5, so scoring stops just under 100%.
    await store.counters.addLlmSpend("2026-12-15", 4.99, 10);
    expect(await handler(event(record(body)))).toEqual({ batchItemFailures: [] });
    expect(metrics.recorded).toMatchObject({
      [METRIC.llmBudgetExhausted]: [1],
      [METRIC.llmBudgetUsedPercent]: [99.8],
    });
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("discovered");
  });
});
