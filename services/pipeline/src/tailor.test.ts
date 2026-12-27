import type { CoverLetter, JudgedLine, LlmStepResult, TailoredResume } from "@job-agent/core";
import { LlmRefusalError } from "@job-agent/llm";
import { recordingLogger, type TailorSteps } from "@job-agent/pipeline";
import { createConfigLoader, createMemoryStore } from "@job-agent/store";
import type { SQSEvent, SQSRecord } from "aws-lambda";
import { describe, expect, it } from "vitest";
import { seedConfig } from "./__fixtures__/config.ts";
import { NOW, makeJob, seedDiscovered } from "./__fixtures__/job.ts";
import { METRIC, recordingMetrics } from "./observability.ts";
import { createTailorHandler } from "./tailor.ts";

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
    eventSourceARN: "arn:aws:sqs:us-east-1:123456789012:tailor",
    awsRegion: "us-east-1",
  };
}
const event = (...records: SQSRecord[]): SQSEvent => ({ Records: records });

function step<T>(output: T): LlmStepResult<T> {
  return {
    output,
    model: "fake",
    promptVersion: "test",
    usage: {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      costUsd: 0.1,
    },
    attempts: 1,
    durationMs: 1,
  };
}

const resume: TailoredResume = {
  summary: null,
  experience: [
    {
      experienceId: "acme-payments",
      bullets: [
        { text: "Added idempotency keys.", sourceIds: ["acme-idempotency"] },
        { text: "Mentored engineers.", sourceIds: ["acme-mentoring"] },
      ],
    },
    {
      experienceId: "initech",
      bullets: [
        { text: "Built CI.", sourceIds: ["initech-ci"] },
        { text: "Moved to AWS.", sourceIds: ["initech-aws-migration"] },
      ],
    },
  ],
  projects: [],
  skills: [],
  educationIds: [],
  requirementsAddressed: [],
};
const letter: CoverLetter = {
  paragraphs: [{ text: `Why Acme. ${"word ".repeat(170).trim()}`, sourceIds: [] }],
};

function steps(tailor: TailoredResume | Error = resume): TailorSteps {
  return {
    tailor: () =>
      tailor instanceof Error ? Promise.reject(tailor) : Promise.resolve(step(tailor)),
    judge: (input) =>
      Promise.resolve(
        step(
          input.lines.map((l): JudgedLine => ({
            document: l.path.startsWith("cover_letter:") ? "cover_letter" : "resume",
            path: l.path.replace(/^[a-z_]+:/, ""),
            verdict: "supported",
            reason: "ok",
          })),
        ),
      ),
    coverLetter: () => Promise.resolve(step(letter)),
    answers: () => Promise.resolve(step({})),
  };
}

async function harness(options: { tailor?: TailoredResume | Error } = {}) {
  const store = createMemoryStore();
  await seedConfig(store.objects);
  const app = await seedDiscovered(
    store,
    makeJob({ descriptionText: "Please send a cover letter." }),
  );
  await store.applications.save({ ...app, status: "tailoring" }, "discovered");
  const metrics = recordingMetrics();
  const handler = createTailorHandler({
    store,
    config: createConfigLoader(store.objects),
    steps: steps(options.tailor),
    fetchQuestions: () => Promise.resolve(null),
    render: {
      resume: () => Promise.resolve({ pdf: new Uint8Array([1]), pages: 1 }),
      coverLetter: () => Promise.resolve({ pdf: new Uint8Array([2]), pages: 1 }),
    },
    plannedUsd: 1,
    now: () => NOW,
    log: recordingLogger(),
    metrics,
  });
  return { store, metrics, handler };
}

const body = JSON.stringify({ jobId: "greenhouse:acme:1001" });

describe("tailor handler", () => {
  it("tailors with the pushed config and reports the outcome", async () => {
    const { store, metrics, handler } = await harness();
    expect(await handler(event(record(body)))).toEqual({ batchItemFailures: [] });
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("ready_for_review");
    expect((await store.revisions.latest("greenhouse:acme:1001"))?.coverLetter).toEqual(letter);
    expect(metrics.recorded).toMatchObject({
      [METRIC.applicationsReady]: [1],
      [METRIC.openQuestions]: [0],
    });
    expect(metrics.recorded[METRIC.llmCostUsd]?.[0]).toBeCloseTo(0.3);
  });

  it("marks a refusal as needs_attention and consumes the message", async () => {
    const { store, metrics, handler } = await harness({
      tailor: new LlmRefusalError("cyber", null),
    });
    expect(await handler(event(record(body)))).toEqual({ batchItemFailures: [] });
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("needs_attention");
    expect(metrics.recorded).toMatchObject({ [METRIC.jobsNeedAttention]: [1] });
  });

  it("reports a transient failure as a batch item failure and drops malformed messages", async () => {
    const transient = Object.assign(new Error("overloaded"), { name: "APIConnectionError" });
    const { store, handler } = await harness({ tailor: transient });
    expect(await handler(event(record("nope", "bad"), record(body, "m-fail")))).toEqual({
      batchItemFailures: [{ itemIdentifier: "m-fail" }],
    });
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("tailoring");
  });
});
