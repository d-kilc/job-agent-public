import { createMemoryStore } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { NOW, makePreferences } from "../__fixtures__/job.ts";
import { fakeSigner, localConfig, seedApproved } from "../__fixtures__/runner.ts";
import { recordingLogger } from "../log.ts";
import { claimApplication, type RunnerDeps } from "./claim.ts";

function deps(
  overrides: Partial<RunnerDeps> = {},
): RunnerDeps & { sign: ReturnType<typeof fakeSigner> } {
  const sign = fakeSigner();
  return {
    store: createMemoryStore(),
    config: localConfig(),
    sign,
    now: () => NOW,
    log: recordingLogger(),
    ...overrides,
  } as RunnerDeps & { sign: ReturnType<typeof fakeSigner> };
}

const request = { ats: ["greenhouse" as const] };

describe("claimApplication", () => {
  it("refuses while the kill switch is off, and records the heartbeat anyway", async () => {
    const d = deps();
    await seedApproved(d.store);
    const result = await claimApplication(d, request, "runner-1");
    expect(result.outcome).toBe("submissions_disabled");
    expect((await d.store.applications.get("greenhouse:acme:1001"))?.status).toBe("approved");
    expect((await d.store.runner.get()).lastHeartbeatAt).toBe(NOW.toISOString());
  });

  it("refuses while the pipeline is paused", async () => {
    const d = deps();
    await d.store.flags.set({ submissionsEnabled: true, pipelineEnabled: false }, NOW);
    await seedApproved(d.store);
    expect((await claimApplication(d, request, "runner-1")).outcome).toBe("pipeline_paused");
  });

  it("claims the oldest approved application with a lease, an attempt and the packet", async () => {
    const d = deps();
    await d.store.flags.set({ submissionsEnabled: true }, NOW);
    await seedApproved(d.store, { job: { externalId: "2" }, updatedAt: "2026-12-14T00:00:00Z" });
    await seedApproved(d.store, { job: { externalId: "1" }, updatedAt: "2026-12-13T00:00:00Z" });

    const result = await claimApplication(d, request, "runner-1");
    if (result.outcome !== "claimed") throw new Error(result.outcome);
    expect(result.packet.jobId).toBe("greenhouse:acme:1");
    expect(result.application.status).toBe("submitting");
    expect(result.application.lease).toEqual({
      owner: "runner-1",
      expiresAt: "2026-12-15T12:15:00.000Z",
      attemptStartedAt: NOW.toISOString(),
    });
    expect(result.application.history.at(-1)).toMatchObject({
      from: "approved",
      to: "submitting",
      actor: "runner",
      reason: "claimed",
    });
    expect(await d.store.applications.get("greenhouse:acme:1")).toEqual(result.application);
    expect(await d.store.attempts.list("greenhouse:acme:1")).toEqual([
      {
        jobId: "greenhouse:acme:1",
        startedAt: NOW.toISOString(),
        owner: "runner-1",
        revision: 1,
        finishedAt: null,
        outcome: null,
        reason: null,
        fieldKeys: [],
        evidence: null,
        artifacts: { beforeSubmit: null, afterSubmit: null, trace: null },
      },
    ]);
    expect(await d.store.counters.submissions("2026-12-15")).toBe(1);
    expect(result.packet).toMatchObject({
      ats: "greenhouse",
      applyUrl: "https://boards.greenhouse.io/acme/jobs/1001#app",
      title: "Senior Software Engineer",
      companyName: "Acme",
      revision: 1,
      leaseExpiresAt: "2026-12-15T12:15:00.000Z",
      documents: {
        resume: "https://bucket.s3.amazonaws.com/jobs/greenhouse/acme/1/rev-1/resume.pdf?get",
        coverLetter: null,
      },
      artifactUploadUrls: {
        beforeSubmit: `https://bucket.s3.amazonaws.com/attempts/greenhouse/acme/1/${NOW.toISOString()}/before-submit.png?put`,
        afterSubmit: `https://bucket.s3.amazonaws.com/attempts/greenhouse/acme/1/${NOW.toISOString()}/after-submit.png?put`,
        trace: `https://bucket.s3.amazonaws.com/attempts/greenhouse/acme/1/${NOW.toISOString()}/trace.zip?put`,
      },
    });
    expect(result.packet.expectedQuestions?.questions.map((q) => q.key)).toEqual([
      "first_name",
      "resume",
      "question_1",
      "question_2",
    ]);
    expect(result.packet.plan.map((p) => p.fieldKey)).toEqual([
      "first_name",
      "resume",
      "question_1",
    ]);
    expect((await d.store.runner.get()).lastClaimAt).toBe(NOW.toISOString());

    // The other one is still approved, and a second claim takes it.
    expect((await d.store.applications.get("greenhouse:acme:2"))?.status).toBe("approved");
    const second = await claimApplication(d, request, "runner-1");
    expect(second.outcome).toBe("claimed");
    expect((await claimApplication(d, request, "runner-1")).outcome).toBe("nothing_approved");
  });

  it("stops at the daily cap without writing", async () => {
    const d = deps({
      config: localConfig(makePreferences({ autonomy: { dailySubmissionCap: 1 } })),
    });
    await d.store.flags.set({ submissionsEnabled: true }, NOW);
    await seedApproved(d.store, { job: { externalId: "1" } });
    await seedApproved(d.store, { job: { externalId: "2" } });
    expect((await claimApplication(d, request, "runner-1")).outcome).toBe("claimed");
    expect((await claimApplication(d, request, "runner-1")).outcome).toBe("daily_cap_reached");
    expect((await d.store.applications.get("greenhouse:acme:2"))?.status).toBe("approved");
    expect(await d.store.counters.submissions("2026-12-15")).toBe(1);
  });

  it("skips a company at its 30-day cap and an ATS the runner can't drive", async () => {
    const d = deps();
    await d.store.flags.set({ submissionsEnabled: true }, NOW);
    await seedApproved(d.store, { job: { externalId: "1", companyToken: "full" } });
    await seedApproved(d.store, {
      job: {
        externalId: "2",
        companyToken: "lv",
        ats: "lever",
        applyUrl: "https://jobs.lever.co/lv/2/apply",
      },
    });
    await seedApproved(d.store, { job: { externalId: "3", companyToken: "open" } });
    for (const n of [1, 2]) {
      await d.store.counters.recordCompanySubmission(
        "greenhouse",
        "full",
        `greenhouse:full:${String(n)}0`,
        "2026-12-01T00:00:00Z",
      );
    }
    const result = await claimApplication(d, request, "runner-1");
    if (result.outcome !== "claimed") throw new Error(result.outcome);
    expect(result.packet.jobId).toBe("greenhouse:open:3");
    expect((await d.store.applications.get("greenhouse:full:1"))?.status).toBe("approved");
    expect((await d.store.applications.get("lever:lv:2"))?.status).toBe("approved");
  });

  it("claims nothing when nothing is approved", async () => {
    const d = deps();
    await d.store.flags.set({ submissionsEnabled: true }, NOW);
    await seedApproved(d.store, { status: "ready_for_review" });
    expect((await claimApplication(d, request, "runner-1")).outcome).toBe("nothing_approved");
  });

  it("hands over a packet without questions when the form was never fetched", async () => {
    const d = deps();
    await d.store.flags.set({ submissionsEnabled: true }, NOW);
    await seedApproved(d.store, { questions: null });
    const result = await claimApplication(d, request, "runner-1");
    if (result.outcome !== "claimed") throw new Error(result.outcome);
    expect(result.packet.expectedQuestions).toBeNull();
    expect(result.packet.plan.map((p) => p.fieldKey)).toEqual([
      "first_name",
      "resume",
      "question_1",
    ]);
  });
});
