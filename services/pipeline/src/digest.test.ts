import { newApplication } from "@job-agent/core";
import { recordingLogger } from "@job-agent/pipeline";
import { createMemoryStore } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { NOW, makeJob } from "./__fixtures__/job.ts";
import { createDigestHandler, renderDigest } from "./digest.ts";
import { METRIC, recordingMetrics } from "./observability.ts";

function harness() {
  const store = createMemoryStore();
  const sent: { subject: string; message: string }[] = [];
  const metrics = recordingMetrics();
  const handler = createDigestHandler({
    store,
    publish: (subject, message) => {
      sent.push({ subject, message });
      return Promise.resolve();
    },
    webUrl: "https://app.example.com",
    now: () => NOW,
    log: recordingLogger(),
    metrics,
  });
  return { store, sent, metrics, handler };
}

describe("digest handler", () => {
  it("sends nothing when nothing waits", async () => {
    const { sent, handler } = harness();
    expect(await handler()).toMatchObject({ sent: false, counts: { readyForReview: 0 } });
    expect(sent).toEqual([]);
  });

  it("emails counts and links, never content, when something waits", async () => {
    const { store, sent, metrics, handler } = harness();
    for (const [n, status] of [
      ["1", "ready_for_review"],
      ["2", "ready_for_review"],
      ["3", "needs_attention"],
    ] as const) {
      const job = makeJob({ id: `greenhouse:acme:${n}`, externalId: n });
      await store.jobs.create(job);
      await store.applications.create({ ...newApplication(job.id, NOW.toISOString()), status });
    }
    await store.openQuestions.ask({
      id: "q1",
      label: "Are you willing to relocate?",
      description: null,
      kind: "select",
      options: [],
      category: "custom",
      required: true,
      status: "open",
      jobIds: ["greenhouse:acme:1"],
      firstJobId: "greenhouse:acme:1",
      createdAt: NOW.toISOString(),
      answeredAt: null,
      answerId: null,
    });
    await store.counters.addLlmSpend("2026-12-15", 1.25, 3);
    const result = await handler();
    expect(result).toMatchObject({
      sent: true,
      counts: {
        readyForReview: 2,
        needsAttention: 1,
        openQuestions: 1,
        approved: 0,
        spendTodayUsd: 1.25,
      },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toBe("job-agent: 2 to review, 1 question(s), 1 need attention");
    expect(sent[0]?.message).toBe(renderDigest(result.counts, "https://app.example.com"));
    expect(sent[0]?.message).toContain("https://app.example.com/review");
    expect(sent[0]?.message).not.toContain("relocate");
    expect(metrics.recorded).toMatchObject({ [METRIC.digestSent]: [1] });
  });
});
