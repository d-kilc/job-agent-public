import type { JobId } from "@job-agent/core";
import { recordingLogger, type DiscoverFn } from "@job-agent/pipeline";
import { ConfigMissingError, createConfigLoader, createMemoryStore } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { seedConfig } from "./__fixtures__/config.ts";
import { NOW, makeJob } from "./__fixtures__/job.ts";
import { createDiscoverHandler } from "./discover.ts";
import { METRIC, recordingMetrics } from "./observability.ts";

const oneJobBoard: DiscoverFn = (companies) =>
  Promise.resolve({
    jobs: [makeJob()],
    run: {
      startedAt: NOW.toISOString(),
      finishedAt: NOW.toISOString(),
      companies: companies.map((c) => ({
        companyName: c.name,
        ats: c.ats,
        token: c.token,
        ok: true,
        jobCount: 1,
        skippedCount: 0,
        durationMs: 1,
        error: null,
      })),
      totalJobs: 1,
      failedCompanies: 0,
    },
  });

async function harness(seed = true) {
  const store = createMemoryStore();
  if (seed) await seedConfig(store.objects);
  const enqueued: JobId[][] = [];
  const metrics = recordingMetrics();
  const polled: string[][] = [];
  const handler = createDiscoverHandler({
    store,
    config: createConfigLoader(store.objects),
    discover: (companies) => {
      polled.push(companies.map((c) => c.token));
      return oneJobBoard(companies);
    },
    enqueue: (ids) => {
      enqueued.push([...ids]);
      return Promise.resolve();
    },
    now: () => NOW,
    log: recordingLogger(),
    metrics,
  });
  return { store, enqueued, metrics, polled, handler };
}

describe("discover handler", () => {
  it("polls only enabled companies from the pushed config, stores and enqueues, and publishes metrics", async () => {
    const { store, enqueued, metrics, polled, handler } = await harness();
    const result = await handler();
    expect(result.status).toBe("ran");
    expect(polled).toEqual([["acme"]]);
    expect(enqueued).toEqual([["greenhouse:acme:1001"]]);
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("discovered");
    expect(metrics.recorded).toMatchObject({
      [METRIC.discoverySucceeded]: [1],
      [METRIC.jobsNew]: [1],
      [METRIC.jobsEnqueued]: [1],
      [METRIC.companiesFailed]: [0],
    });
  });

  it("fails clearly when the config was never pushed", async () => {
    const { handler } = await harness(false);
    await expect(handler()).rejects.toBeInstanceOf(ConfigMissingError);
  });

  it("publishes no success metric while paused, so the staleness alarm still fires", async () => {
    const { store, metrics, handler } = await harness();
    await store.flags.set({ pipelineEnabled: false }, NOW);
    expect(await handler()).toEqual({ status: "paused" });
    expect(metrics.recorded[METRIC.discoverySucceeded]).toBeUndefined();
  });
});
