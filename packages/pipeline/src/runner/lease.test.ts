import { createMemoryStore } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { NOW } from "../__fixtures__/job.ts";
import { fakeSigner, localConfig, seedApproved } from "../__fixtures__/runner.ts";
import { recordingLogger } from "../log.ts";
import { claimApplication } from "./claim.ts";
import {
  heartbeatApplication,
  recordResult,
  runnerHeartbeat,
  sweepLeases,
  type LeaseDeps,
} from "./lease.ts";

const JOB = "greenhouse:acme:1001";

const NONE = { beforeSubmit: false, afterSubmit: false, trace: false };

async function claimed() {
  const store = createMemoryStore();
  await store.flags.set({ submissionsEnabled: true }, NOW);
  await seedApproved(store);
  const deps: LeaseDeps = { store, now: () => NOW, log: recordingLogger() };
  const result = await claimApplication(
    { ...deps, config: localConfig(), sign: fakeSigner() },
    { ats: ["greenhouse"] },
    "runner-1",
  );
  if (result.outcome !== "claimed") throw new Error(result.outcome);
  return { store, deps };
}

const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60 * 1000);

describe("heartbeatApplication", () => {
  it("extends a live lease and reports the kill switch", async () => {
    const { store, deps: base } = await claimed();
    const deps = { ...base, now: () => later(5) };
    const response = await heartbeatApplication(deps, JOB, "runner-1");
    expect(response).toEqual({
      lease: "held",
      leaseExpiresAt: later(20).toISOString(),
      submissionsEnabled: true,
    });
    expect((await store.applications.get(JOB))?.lease?.expiresAt).toBe(later(20).toISOString());
    await store.flags.set({ submissionsEnabled: false }, NOW);
    expect(await heartbeatApplication(deps, JOB, "runner-1")).toMatchObject({
      lease: "held",
      submissionsEnabled: false,
    });
  });

  it("is lost for another owner, after expiry, and for an unknown job", async () => {
    const { deps } = await claimed();
    expect((await heartbeatApplication(deps, JOB, "runner-2")).lease).toBe("lost");
    expect(
      (await heartbeatApplication({ ...deps, now: () => later(16) }, JOB, "runner-1")).lease,
    ).toBe("lost");
    expect((await heartbeatApplication(deps, "greenhouse:acme:404", "runner-1")).lease).toBe(
      "lost",
    );
  });
});

describe("runnerHeartbeat", () => {
  it("records when the runner last ran", async () => {
    const store = createMemoryStore();
    const state = await runnerHeartbeat({ store, now: () => NOW }, "0.1.0");
    expect(state).toEqual({
      lastHeartbeatAt: NOW.toISOString(),
      lastClaimAt: null,
      runnerVersion: "0.1.0",
    });
  });
});

describe("recordResult", () => {
  it("records a submission: status, lease cleared, attempt finished, company cap counted", async () => {
    const { store, deps: base } = await claimed();
    const deps = { ...base, now: () => later(3) };
    const result = await recordResult(deps, JOB, "runner-1", {
      outcome: "submitted",
      evidence: "https://boards.greenhouse.io/acme/jobs/1001/confirmation",
      artifacts: { beforeSubmit: true, afterSubmit: true, trace: false },
    });
    if (result.outcome !== "ok") throw new Error(result.outcome);
    expect(result.application.status).toBe("submitted");
    expect(result.application.lease).toBeNull();
    expect(result.application.history.at(-1)).toMatchObject({
      from: "submitting",
      to: "submitted",
      actor: "runner",
      reason: "confirmed",
    });
    expect(result.attempt).toMatchObject({
      finishedAt: later(3).toISOString(),
      outcome: "submitted",
      reason: null,
      evidence: "https://boards.greenhouse.io/acme/jobs/1001/confirmation",
      artifacts: {
        beforeSubmit: `attempts/greenhouse/acme/1001/${NOW.toISOString()}/before-submit.png`,
        afterSubmit: `attempts/greenhouse/acme/1001/${NOW.toISOString()}/after-submit.png`,
        trace: null,
      },
    });
    expect(await store.attempts.get(JOB, NOW.toISOString())).toEqual(result.attempt);
    expect(
      await store.counters.companySubmissionsSince("greenhouse", "acme", "2026-12-01T00:00:00Z"),
    ).toBe(1);
    // Once: a second report finds no lease.
    expect(
      await recordResult(deps, JOB, "runner-1", {
        outcome: "submitted",
        evidence: "again",
        artifacts: NONE,
      }),
    ).toEqual({ outcome: "not_leased", status: "submitted" });
  });

  it("records needs_attention with the reason and field keys, never a retry", async () => {
    const { store, deps } = await claimed();
    const result = await recordResult(deps, JOB, "runner-1", {
      outcome: "needs_attention",
      reason: "form_changed",
      fieldKeys: ["question_9"],
      evidence: "required field question_9 is not in the plan",
      artifacts: { ...NONE, beforeSubmit: true },
    });
    if (result.outcome !== "ok") throw new Error(result.outcome);
    expect(result.application.status).toBe("needs_attention");
    expect(result.application.history.at(-1)?.reason).toBe("form_changed");
    expect(result.attempt).toMatchObject({
      outcome: "needs_attention",
      reason: "form_changed",
      fieldKeys: ["question_9"],
    });
    expect(
      await store.counters.companySubmissionsSince("greenhouse", "acme", "2026-12-01T00:00:00Z"),
    ).toBe(0);
  });

  it("closes an application whose posting is gone", async () => {
    const { deps } = await claimed();
    const result = await recordResult(deps, JOB, "runner-1", {
      outcome: "closed",
      evidence: "404",
      artifacts: NONE,
    });
    if (result.outcome !== "ok") throw new Error(result.outcome);
    expect(result.application.status).toBe("closed");
    expect(result.application.history.at(-1)?.reason).toBe("posting_gone");
  });

  it("refuses a result from a runner that doesn't hold the lease", async () => {
    const { store, deps } = await claimed();
    expect(
      await recordResult(deps, JOB, "runner-2", {
        outcome: "submitted",
        evidence: "x",
        artifacts: NONE,
      }),
    ).toEqual({ outcome: "not_leased", status: "submitting" });
    expect((await store.applications.get(JOB))?.status).toBe("submitting");
    expect(
      await recordResult(deps, "greenhouse:acme:404", "runner-1", {
        outcome: "submitted",
        evidence: "x",
        artifacts: NONE,
      }),
    ).toEqual({ outcome: "not_found" });
  });

  it("accepts a late submitted result after the sweeper expired the lease", async () => {
    const { store, deps } = await claimed();
    const swept = await sweepLeases({ ...deps, now: () => later(16) });
    expect(swept.expired).toEqual([JOB]);
    const late = { ...deps, now: () => later(17) };
    const result = await recordResult(late, JOB, "runner-1", {
      outcome: "submitted",
      evidence: "confirmation page",
      artifacts: { ...NONE, afterSubmit: true },
    });
    if (result.outcome !== "ok") throw new Error(result.outcome);
    expect(result.application.status).toBe("submitted");
    expect(result.application.history.map((h) => h.to)).toEqual([
      "approved",
      "submitting",
      "needs_attention",
      "submitted",
    ]);
    expect((await store.attempts.get(JOB, NOW.toISOString()))?.outcome).toBe("submitted");
    // A late failure only completes the attempt; the application stays with the human.
    const { store: store2, deps: deps2 } = await claimed();
    await sweepLeases({ ...deps2, now: () => later(16) });
    const failed = await recordResult({ ...deps2, now: () => later(17) }, JOB, "runner-1", {
      outcome: "needs_attention",
      reason: "error",
      fieldKeys: [],
      evidence: "crashed",
      artifacts: NONE,
    });
    expect(failed.outcome).toBe("ok");
    expect((await store2.applications.get(JOB))?.status).toBe("needs_attention");
    expect((await store2.attempts.get(JOB, NOW.toISOString()))?.reason).toBe("error");
  });
});

describe("sweepLeases", () => {
  it("moves only expired leases to needs_attention and finishes their attempts", async () => {
    const { store, deps } = await claimed();
    expect(await sweepLeases({ ...deps, now: () => later(14) })).toEqual({
      expired: [],
      approvedWaiting: 0,
      runnerStale: false,
    });
    const swept = await sweepLeases({ ...deps, now: () => later(15) });
    expect(swept.expired).toEqual([JOB]);
    const app = await store.applications.get(JOB);
    expect(app?.status).toBe("needs_attention");
    expect(app?.lease).toBeNull();
    expect(app?.history.at(-1)).toMatchObject({ actor: "system", reason: "lease_expired" });
    expect(await store.attempts.get(JOB, NOW.toISOString())).toMatchObject({
      outcome: "needs_attention",
      reason: "lease_expired",
      finishedAt: later(15).toISOString(),
    });
    expect((await sweepLeases({ ...deps, now: () => later(30) })).expired).toEqual([]);
  });

  it("flags a stale runner only while approved work waits", async () => {
    const store = createMemoryStore();
    const deps: LeaseDeps = { store, now: () => NOW, log: recordingLogger() };
    expect((await sweepLeases(deps)).runnerStale).toBe(false);
    await seedApproved(store);
    expect(await sweepLeases(deps)).toMatchObject({ approvedWaiting: 1, runnerStale: true });
    await store.runner.update({ lastHeartbeatAt: later(-47 * 60).toISOString() });
    expect((await sweepLeases(deps)).runnerStale).toBe(false);
    await store.runner.update({ lastHeartbeatAt: later(-49 * 60).toISOString() });
    expect((await sweepLeases(deps)).runnerStale).toBe(true);
  });
});
