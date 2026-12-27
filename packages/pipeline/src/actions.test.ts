import type { Application, ApplicationStatus } from "@job-agent/core";
import { createMemoryStore } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { promoteJob, setManualStatus, skipApplication } from "./actions.ts";

const NOW = new Date("2026-12-15T12:00:00Z");

function app(status: ApplicationStatus, jobId = "greenhouse:acme:1"): Application {
  return {
    jobId,
    status,
    history: [],
    filterReasons: [],
    revisions: 0,
    approvedRevision: null,
    feedback: null,
    openQuestionIds: [],
    lease: null,
    fit: null,
    createdAt: "2026-12-10T00:00:00Z",
    updatedAt: "2026-12-10T00:00:00Z",
  };
}

async function seeded(status: ApplicationStatus) {
  const store = createMemoryStore();
  await store.applications.create(app(status));
  return { store, deps: { store, now: () => NOW } };
}

describe("promote", () => {
  it.each(["filtered_out", "below_threshold", "needs_attention"] as const)(
    "moves %s to tailoring with a user history entry",
    async (status) => {
      const { store, deps } = await seeded(status);
      const result = await promoteJob(deps, "greenhouse:acme:1");
      expect(result.outcome).toBe("ok");
      const stored = await store.applications.get("greenhouse:acme:1");
      expect(stored?.status).toBe("tailoring");
      expect(stored?.history).toEqual([
        { from: status, to: "tailoring", at: NOW.toISOString(), actor: "user", reason: "promoted" },
      ]);
    },
  );

  it.each([
    "discovered",
    "scored",
    "ready_for_review",
    "approved",
    "submitted",
    "skipped",
  ] as const)("refuses from %s", async (status) => {
    const { store, deps } = await seeded(status);
    expect(await promoteJob(deps, "greenhouse:acme:1")).toEqual({
      outcome: "invalid",
      from: status,
      to: "tailoring",
    });
    expect((await store.applications.get("greenhouse:acme:1"))?.status).toBe(status);
  });

  it("reports an unknown job", async () => {
    const { deps } = await seeded("filtered_out");
    expect(await promoteJob(deps, "greenhouse:acme:404")).toEqual({ outcome: "not_found" });
  });

  it("loses the race when the status changed after it was read", async () => {
    const { store, deps } = await seeded("below_threshold");
    const racing = {
      ...deps,
      store: {
        applications: {
          ...store.applications,
          get: async (jobId: string) => {
            const current = await store.applications.get(jobId);
            // Someone else promotes between our read and our write.
            if (current) {
              await store.applications.save({ ...current, status: "tailoring" }, current.status);
            }
            return current;
          },
        },
      },
    };
    expect(await promoteJob(racing, "greenhouse:acme:1")).toEqual({ outcome: "conflict" });
  });
});

describe("skip", () => {
  it("records the reason", async () => {
    const { store, deps } = await seeded("ready_for_review");
    const result = await skipApplication(deps, "greenhouse:acme:1", "not a fit");
    expect(result.outcome).toBe("ok");
    expect((await store.applications.get("greenhouse:acme:1"))?.history[0]).toMatchObject({
      to: "skipped",
      actor: "user",
      reason: "not a fit",
    });
  });

  it("is refused where the table has no skip edge", async () => {
    const { deps } = await seeded("submitted");
    expect(await skipApplication(deps, "greenhouse:acme:1")).toMatchObject({ outcome: "invalid" });
  });
});

describe("manual status", () => {
  it("records a hand-made submission from needs_attention and later outcomes", async () => {
    const { store, deps } = await seeded("needs_attention");
    expect(await setManualStatus(deps, "greenhouse:acme:1", "submitted")).toMatchObject({
      outcome: "ok",
    });
    expect(await setManualStatus(deps, "greenhouse:acme:1", "interviewing")).toMatchObject({
      outcome: "ok",
    });
    expect(await setManualStatus(deps, "greenhouse:acme:1", "offer", "verbal")).toMatchObject({
      outcome: "ok",
    });
    expect((await store.applications.get("greenhouse:acme:1"))?.history.map((h) => h.to)).toEqual([
      "submitted",
      "interviewing",
      "offer",
    ]);
  });

  it("never touches an application a runner holds (submitting): only its result or the sweeper may", async () => {
    const { deps } = await seeded("submitting");
    expect(await setManualStatus(deps, "greenhouse:acme:1", "submitted")).toMatchObject({
      outcome: "invalid",
      from: "submitting",
    });
  });

  it("cannot mark a discovered job submitted (the table has no such edge)", async () => {
    const { deps } = await seeded("discovered");
    expect(await setManualStatus(deps, "greenhouse:acme:1", "submitted")).toMatchObject({
      outcome: "invalid",
    });
  });
});
