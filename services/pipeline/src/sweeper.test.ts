import { newApplication } from "@job-agent/core";
import { recordingLogger } from "@job-agent/pipeline";
import { createMemoryStore } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { NOW, makeJob } from "./__fixtures__/job.ts";
import { METRIC, recordingMetrics } from "./observability.ts";
import { createSweeperHandler } from "./sweeper.ts";

const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60 * 1000);

describe("sweeper handler", () => {
  it("expires overdue leases to needs_attention, publishes the counts and the stale-runner signal", async () => {
    const store = createMemoryStore();
    const metrics = recordingMetrics();
    for (const [n, status] of [
      ["1", "submitting"],
      ["2", "submitting"],
      ["3", "approved"],
    ] as const) {
      const job = makeJob({ id: `greenhouse:acme:${n}`, externalId: n });
      await store.jobs.create(job);
      const base = { ...newApplication(job.id, NOW.toISOString()), status };
      await store.applications.create(
        status === "submitting"
          ? {
              ...base,
              history: [
                { from: "approved", to: "submitting", at: NOW.toISOString(), actor: "runner" },
              ],
              lease: {
                owner: "runner-abc",
                // Job 1 ran out; job 2 still has time.
                expiresAt: later(n === "1" ? 10 : 20).toISOString(),
                attemptStartedAt: NOW.toISOString(),
              },
            }
          : base,
      );
      if (status === "submitting") {
        await store.attempts.put({
          jobId: job.id,
          startedAt: NOW.toISOString(),
          owner: "runner-abc",
          revision: 1,
          finishedAt: null,
          outcome: null,
          reason: null,
          fieldKeys: [],
          evidence: null,
          artifacts: { beforeSubmit: null, afterSubmit: null, trace: null },
        });
      }
    }
    const handler = createSweeperHandler({
      store,
      now: () => later(15),
      log: recordingLogger(),
      metrics,
    });
    const result = await handler();
    expect(result).toEqual({
      expired: ["greenhouse:acme:1"],
      approvedWaiting: 1,
      runnerStale: true,
    });
    expect((await store.applications.get("greenhouse:acme:1"))?.status).toBe("needs_attention");
    expect((await store.applications.get("greenhouse:acme:2"))?.status).toBe("submitting");
    expect((await store.attempts.get("greenhouse:acme:1", NOW.toISOString()))?.reason).toBe(
      "lease_expired",
    );
    expect(metrics.recorded).toEqual({
      [METRIC.leasesExpired]: [1],
      [METRIC.approvedWaiting]: [1],
      [METRIC.runnerStale]: [1],
    });
  });
});
