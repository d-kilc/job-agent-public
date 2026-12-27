import { createMemoryStore } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { NOW } from "../__fixtures__/job.ts";
import { seedApproved } from "../__fixtures__/runner.ts";
import { appliedByHand } from "./applied-by-hand.ts";

const JOB = "greenhouse:acme:1001";

describe("appliedByHand", () => {
  it("records approval and the manual submission in one write and counts the company", async () => {
    const store = createMemoryStore();
    await seedApproved(store, { status: "ready_for_review" });
    const result = await appliedByHand({ store, now: () => NOW }, JOB, 1);
    if (result.outcome !== "ok") throw new Error(result.outcome);
    expect(result.application.status).toBe("submitted");
    expect(result.application.approvedRevision).toBe(1);
    expect(result.application.history.slice(-2)).toEqual([
      { from: "ready_for_review", to: "approved", at: NOW.toISOString(), actor: "user" },
      {
        from: "approved",
        to: "submitted",
        at: NOW.toISOString(),
        actor: "user",
        reason: "applied by hand (assisted mode)",
      },
    ]);
    expect(await store.applications.get(JOB)).toEqual(result.application);
    expect(
      await store.counters.companySubmissionsSince("greenhouse", "acme", "2026-12-01T00:00:00Z"),
    ).toBe(1);
  });

  it("records one you approved earlier, unless a runner has claimed it", async () => {
    const store = createMemoryStore();
    await seedApproved(store);
    const deps = { store, now: () => NOW };
    const before = await store.applications.get(JOB);
    if (before?.status !== "approved") throw new Error("expected an approved application");
    const result = await appliedByHand(deps, JOB, 1);
    if (result.outcome !== "ok") throw new Error(result.outcome);
    expect(result.application.status).toBe("submitted");
    expect(result.application.history).toHaveLength(before.history.length + 1);
    expect(result.application.history.at(-1)).toMatchObject({ from: "approved", to: "submitted" });
    expect(
      await store.counters.companySubmissionsSince("greenhouse", "acme", "2026-12-01T00:00:00Z"),
    ).toBe(1);

    const claimed = createMemoryStore();
    await seedApproved(claimed, { status: "submitting" });
    expect(await appliedByHand({ store: claimed, now: () => NOW }, JOB, 1)).toMatchObject({
      outcome: "invalid",
      from: "submitting",
    });
  });

  it("applies the approve rules: latest revision, no open questions, a reviewable status", async () => {
    const store = createMemoryStore();
    await seedApproved(store, {
      status: "ready_for_review",
      application: { openQuestionIds: ["q-1"] },
    });
    const deps = { store, now: () => NOW };
    expect(await appliedByHand(deps, JOB, 1)).toEqual({
      outcome: "blocked",
      reason: "open_questions",
    });
    expect(await appliedByHand(deps, JOB, 2)).toEqual({
      outcome: "blocked",
      reason: "not_latest_revision",
    });
    expect(await appliedByHand(deps, "greenhouse:acme:404", 1)).toEqual({ outcome: "not_found" });
    expect((await store.applications.get(JOB))?.status).toBe("ready_for_review");

    const other = createMemoryStore();
    await seedApproved(other, { status: "submitted" });
    expect(await appliedByHand({ store: other, now: () => NOW }, JOB, 1)).toEqual({
      outcome: "invalid",
      from: "submitted",
      to: "approved",
    });
  });
});
