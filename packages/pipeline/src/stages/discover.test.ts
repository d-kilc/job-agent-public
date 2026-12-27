import {
  newApplication,
  type Company,
  type DiscoveryCompanyResult,
  type Job,
  type JobId,
} from "@job-agent/core";
import { createMemoryStore, postingKey, type Store } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { NOW, makeJob } from "../__fixtures__/job.ts";
import { recordingLogger } from "../log.ts";
import { DEFAULT_ENQUEUE_CAP, needsRefresh, runDiscover, type DiscoverFn } from "./discover.ts";

const acme: Company = {
  name: "Acme",
  ats: "greenhouse",
  token: "acme",
  region: "us",
  priority: "normal",
  enabled: true,
};

function companyResult(overrides: Partial<DiscoveryCompanyResult> = {}): DiscoveryCompanyResult {
  return {
    companyName: "Acme",
    ats: "greenhouse",
    token: "acme",
    ok: true,
    jobCount: 0,
    skippedCount: 0,
    durationMs: 1,
    error: null,
    ...overrides,
  };
}

/** A board that returns the given jobs (or fails) each time it is polled. */
function board(jobs: Job[] | Error): DiscoverFn {
  return () => {
    const ok = !(jobs instanceof Error);
    const list = ok ? jobs : [];
    return Promise.resolve({
      jobs: list,
      run: {
        startedAt: NOW.toISOString(),
        finishedAt: NOW.toISOString(),
        companies: [
          companyResult({
            ok,
            jobCount: list.length,
            error: ok ? null : { kind: "http", message: "500" },
          }),
        ],
        totalJobs: list.length,
        failedCompanies: ok ? 0 : 1,
      },
    });
  };
}

function harness(store: Store = createMemoryStore()) {
  const enqueued: JobId[][] = [];
  const log = recordingLogger();
  const run = (discover: DiscoverFn, now: Date = NOW, enqueueCap?: number) =>
    runDiscover([acme], {
      store,
      discover,
      enqueue: (ids) => {
        enqueued.push([...ids]);
        return Promise.resolve();
      },
      now: () => now,
      log,
      enqueueCap,
    });
  return { store, enqueued, log, run };
}

const j1 = makeJob({ id: "greenhouse:acme:1", externalId: "1" });
const j2 = makeJob({ id: "greenhouse:acme:2", externalId: "2", title: "Backend Engineer" });

describe("runDiscover", () => {
  it("creates a job, its application and its posting once, and enqueues the new id", async () => {
    const { store, enqueued, run } = harness();
    const result = await run(board([j1, j2]));
    expect(result.status).toBe("ran");
    if (result.status !== "ran") return;
    expect(result.run).toMatchObject({
      newCount: 2,
      updatedCount: 0,
      closedCount: 0,
      enqueuedCount: 2,
      pendingCount: 0,
    });
    expect(enqueued).toEqual([[j1.id, j2.id]]);
    expect(await store.applications.get(j1.id)).toMatchObject({ status: "discovered" });
    expect((await store.objects.get(postingKey(j1)))?.body).toBe(JSON.stringify(j1));
    expect(await store.runs.listForDay("2026-12-15")).toHaveLength(1);
  });

  it("reconciles boards handed over as they finish, once each, without returned jobs", async () => {
    const { store, enqueued, run } = harness();
    const returning = board([j1, j2]);
    let handedOver = 0;
    const streaming: DiscoverFn = async (companies, onCompany) => {
      const full = await returning(companies);
      if (onCompany === undefined) return full;
      for (const result of full.run.companies) {
        handedOver += 1;
        await onCompany(result, full.jobs);
      }
      return { run: full.run, jobs: [] };
    };
    const result = await run(streaming);
    expect(handedOver).toBe(1);
    expect(result.status).toBe("ran");
    if (result.status !== "ran") return;
    expect(result.run).toMatchObject({ newCount: 2, updatedCount: 0, enqueuedCount: 2 });
    expect(enqueued).toEqual([[j1.id, j2.id]]);
    expect(await store.applications.get(j2.id)).toMatchObject({ status: "discovered" });
  });

  it("creates no duplicates on a repeated run and only rewrites what changed", async () => {
    const { store, enqueued, run } = harness();
    await run(board([j1, j2]));

    // Same postings a few hours later: nothing to write, nothing new to enqueue.
    const later = new Date(NOW.getTime() + 6 * 60 * 60 * 1000);
    const second = await run(board([j1, j2]), later);
    if (second.status !== "ran") throw new Error("expected a run");
    expect(second.run).toMatchObject({ newCount: 0, updatedCount: 0, closedCount: 0 });
    expect(await store.jobs.listByCompany("greenhouse", "acme")).toHaveLength(2);
    expect((await store.jobs.get(j1.id))?.lastSeenAt).toBe(j1.lastSeenAt);

    // An edited posting is rewritten (and its stored posting replaced); the other is left alone.
    const edited = { ...j1, contentHash: "changed", descriptionText: "New text" };
    const third = await run(board([edited, j2]), later);
    if (third.status !== "ran") throw new Error("expected a run");
    expect(third.run).toMatchObject({ newCount: 0, updatedCount: 1 });
    expect(await store.jobs.get(j1.id)).toMatchObject({
      contentHash: "changed",
      lastSeenAt: later.toISOString(),
    });
    expect((await store.objects.get(postingKey(j1)))?.body).toContain("New text");

    // The backlog (still discovered) is re-enqueued each run, so nothing is ever forgotten.
    expect(enqueued.map((batch) => batch.length)).toEqual([2, 2, 2]);
  });

  it("finishes a posting whose first run crashed after the application was written", async () => {
    const { store, enqueued, run } = harness();
    // Posting and application exist, the job record (the commit marker) does not.
    await store.objects.put(postingKey(j1), JSON.stringify(j1));
    await store.applications.create({
      jobId: j1.id,
      status: "discovered",
      history: [],
      filterReasons: [],
      revisions: 0,
      approvedRevision: null,
      feedback: null,
      openQuestionIds: [],
      lease: null,
      fit: null,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    });
    const result = await run(board([j1]));
    if (result.status !== "ran") throw new Error("expected a run");
    expect(result.run.newCount).toBe(1);
    expect(await store.jobs.get(j1.id)).not.toBeNull();
    expect(enqueued).toEqual([[j1.id]]);
  });

  it("refreshes lastSeenAt at most once a day when nothing changed", () => {
    const stored = {
      id: j1.id,
      companyToken: "acme",
      companyName: "Acme",
      title: j1.title,
      postedAt: j1.postedAt,
      firstSeenAt: j1.firstSeenAt,
      lastSeenAt: "2026-12-15T00:00:00Z",
      contentHash: j1.contentHash,
      missedRuns: 0,
    };
    expect(needsRefresh(stored, j1, new Date("2026-12-15T12:00:00Z"))).toBe(false);
    expect(needsRefresh(stored, j1, new Date("2026-12-16T00:00:00Z"))).toBe(true);
    expect(needsRefresh({ ...stored, missedRuns: 1 }, j1, new Date("2026-12-15T01:00:00Z"))).toBe(
      true,
    );
    expect(
      needsRefresh({ ...stored, contentHash: "x" }, j1, new Date("2026-12-15T01:00:00Z")),
    ).toBe(true);
  });

  it("closes an application after two consecutive misses, never after one or after a failed run", async () => {
    const { store, run } = harness();
    await run(board([j1, j2]));

    await run(board(new Error("board down")));
    expect((await store.jobs.get(j1.id))?.missedRuns).toBe(0);

    await run(board([j2]));
    expect((await store.jobs.get(j1.id))?.missedRuns).toBe(1);
    expect((await store.applications.get(j1.id))?.status).toBe("discovered");

    const result = await run(board([j2]));
    if (result.status !== "ran") throw new Error("expected a run");
    expect(result.run.closedCount).toBe(1);
    expect((await store.jobs.get(j1.id))?.missedRuns).toBe(2);
    expect(await store.applications.get(j1.id)).toMatchObject({
      status: "closed",
      history: [{ from: "discovered", to: "closed", reason: "posting_disappeared" }],
    });

    // Further runs don't keep writing to the closed job, and it is not enqueued again.
    const again = await run(board([j2]));
    if (again.status !== "ran") throw new Error("expected a run");
    expect((await store.jobs.get(j1.id))?.missedRuns).toBe(2);
    expect(again.enqueued).toEqual([j2.id]);
  });

  it("leaves a submitted application alone when its posting disappears", async () => {
    const { store, run } = harness();
    await run(board([j1]));
    const app = await store.applications.get(j1.id);
    if (app === null) throw new Error("expected an application");
    await store.applications.save(
      { ...app, status: "submitted", history: [], updatedAt: NOW.toISOString() },
      "discovered",
    );
    await run(board([]));
    await run(board([]));
    expect((await store.applications.get(j1.id))?.status).toBe("submitted");
  });

  it("resets the miss count when the posting is listed again", async () => {
    const { store, run } = harness();
    await run(board([j1]));
    await run(board([]));
    expect((await store.jobs.get(j1.id))?.missedRuns).toBe(1);
    await run(board([j1]));
    expect((await store.jobs.get(j1.id))?.missedRuns).toBe(0);
    expect((await store.applications.get(j1.id))?.status).toBe("discovered");
  });

  it("enqueues the most recently posted first, backlog and new together, undated backlog last", async () => {
    const { enqueued, run } = harness();
    const posted = (id: string, postedAt: string | null) =>
      makeJob({ id: `greenhouse:acme:${id}`, externalId: id, postedAt });
    const old = posted("old", "2025-01-10T00:00:00Z");
    const recent = posted("recent", "2026-12-10T00:00:00Z");
    const undated = posted("undated", null);
    await run(board([old, undated, recent]));
    // An undated posting counts as posted when it is first found.
    expect(enqueued[0]).toEqual([undated.id, recent.id, old.id]);

    const middle = posted("middle", "2026-06-01T00:00:00Z");
    await run(board([old, undated, recent, middle]), NOW, 3);
    expect(enqueued[1]).toEqual([recent.id, middle.id, old.id]);
  });

  it("caps what one run enqueues and reports the rest as pending", async () => {
    const { enqueued, run } = harness();
    const many = Array.from({ length: 5 }, (_, i) =>
      makeJob({ id: `greenhouse:acme:${i}`, externalId: String(i) }),
    );
    const result = await run(board(many), NOW, 3);
    if (result.status !== "ran") throw new Error("expected a run");
    expect(result.run).toMatchObject({ newCount: 5, enqueuedCount: 3, pendingCount: 2 });
    expect(enqueued[0]).toHaveLength(3);
    expect(DEFAULT_ENQUEUE_CAP).toBeGreaterThan(100);
  });

  it("re-enqueues tailoring applications older than the stale window to the tailor queue", async () => {
    const store = createMemoryStore();
    const retailored: JobId[][] = [];
    const seed = async (job: Job, updatedAt: string) => {
      await store.jobs.create(job);
      await store.applications.create({
        ...newApplication(job.id, updatedAt),
        status: "tailoring",
        updatedAt,
      });
    };
    await seed(j1, "2026-12-15T08:00:00Z"); // 4 hours before NOW: stale
    await seed(j2, "2026-12-15T11:30:00Z"); // 30 minutes: still in flight
    const result = await runDiscover([acme], {
      store,
      discover: board([]),
      enqueue: () => Promise.resolve(),
      enqueueTailor: (ids) => {
        retailored.push([...ids]);
        return Promise.resolve();
      },
      now: () => NOW,
    });
    expect(result.status === "ran" && result.retailored).toEqual([j1.id]);
    expect(retailored).toEqual([[j1.id]]);
  });

  it("does nothing while the pipeline is paused", async () => {
    const { store, enqueued, run, log } = harness();
    await store.flags.set({ pipelineEnabled: false }, NOW);
    expect(await run(board([j1]))).toEqual({ status: "paused" });
    expect(enqueued).toEqual([]);
    expect(await store.jobs.get(j1.id)).toBeNull();
    expect(log.lines.some((l) => l.level === "warn")).toBe(true);
  });

  it("logs ids and counts, never posting text", async () => {
    const { run, log } = harness();
    await run(board([j1]));
    const logged = JSON.stringify(log.lines);
    expect(logged).not.toContain(j1.descriptionText.slice(0, 20));
    expect(logged).not.toContain(j1.title);
  });
});
