import type { FitScore, Job, LlmStepResult } from "@job-agent/core";
import { LlmOutputError, LlmRefusalError } from "@job-agent/llm";
import { createMemoryStore, type Store } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { NOW, makeJob, makePreferences } from "../__fixtures__/job.ts";
import type { Scorer } from "../evaluate.ts";
import { recordingLogger } from "../log.ts";
import { PostingMissingError, savePosting } from "./posting.ts";
import { ScoreFailedError, runEvaluate } from "./evaluate.ts";

const prefs = makePreferences();
const CALL_USD = 0.03;

function fakeScorer(result: number | Error, costUsd = CALL_USD): Scorer {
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
        inputTokens: 100,
        outputTokens: 10,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        costUsd,
      },
      attempts: 1,
      durationMs: 5,
    };
    return Promise.resolve(out);
  };
}

async function seeded(job: Job = makeJob(), store: Store = createMemoryStore()): Promise<Store> {
  await store.jobs.create(job);
  await savePosting(store, job);
  await store.applications.create({
    jobId: job.id,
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
  return store;
}

function evaluate(store: Store, scorer: Scorer, limitUsd = 5) {
  const log = recordingLogger();
  return {
    log,
    result: runEvaluate("greenhouse:acme:1001", {
      store,
      preferences: prefs,
      scorer,
      now: () => NOW,
      log,
      budget: { limitUsd, plannedCallUsd: CALL_USD },
    }),
  };
}

describe("runEvaluate", () => {
  it("hands a job that scored into tailoring to the tailor queue, and only logs when that fails", async () => {
    const store = await seeded();
    const enqueued: string[] = [];
    const log = recordingLogger();
    const deps = {
      store,
      preferences: prefs,
      scorer: fakeScorer(88),
      now: () => NOW,
      log,
      budget: { limitUsd: 5, plannedCallUsd: CALL_USD },
    };
    const result = await runEvaluate("greenhouse:acme:1001", {
      ...deps,
      enqueueTailor: (jobId) => {
        enqueued.push(jobId);
        return Promise.resolve();
      },
    });
    expect(result).toMatchObject({ outcome: "scored", decision: "tailoring" });
    expect(enqueued).toEqual(["greenhouse:acme:1001"]);

    const failing = await seeded();
    const outcome = await runEvaluate("greenhouse:acme:1001", {
      ...deps,
      store: failing,
      enqueueTailor: () => Promise.reject(new Error("sqs down")),
    });
    expect(outcome.outcome).toBe("scored");
    expect((await failing.applications.get("greenhouse:acme:1001"))?.status).toBe("tailoring");
    expect(log.lines.some((l) => l.message.startsWith("could not enqueue for tailoring"))).toBe(
      true,
    );
  });

  it("scores a job that passes the filters and moves it on with the policy's decision", async () => {
    const store = await seeded();
    const { result } = evaluate(store, fakeScorer(88));
    await expect(result).resolves.toMatchObject({
      outcome: "scored",
      decision: "tailoring",
      effectiveScore: 88,
      spend: { day: "2026-12-15", spentUsd: CALL_USD, limitUsd: 5 },
      budget: "ok",
    });
    const app = await store.applications.get("greenhouse:acme:1001");
    expect(app).toMatchObject({ status: "tailoring", fit: { score: 88 } });
    expect(app?.history.map((h) => h.to)).toEqual(["scored", "tailoring"]);
    expect(await store.evaluations.get("greenhouse:acme:1001")).toMatchObject({
      fit: { score: 88 },
      policy: { decision: "tailoring" },
    });
    expect(await store.counters.llmSpend("2026-12-15")).toEqual({
      day: "2026-12-15",
      costUsd: CALL_USD,
      calls: 1,
    });
  });

  it("sends a low score below the threshold", async () => {
    const store = await seeded();
    await expect(evaluate(store, fakeScorer(40)).result).resolves.toMatchObject({
      outcome: "scored",
      decision: "below_threshold",
    });
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("below_threshold");
  });

  it("filters out without spending anything and records every failing reason", async () => {
    const store = await seeded(
      makeJob({ title: "Engineering Manager", employmentType: "contract" }),
    );
    let calls = 0;
    const { result } = evaluate(store, () => {
      calls += 1;
      return fakeScorer(90)(makeJob());
    });
    const outcome = await result;
    expect(outcome.outcome).toBe("filtered_out");
    if (outcome.outcome !== "filtered_out") return;
    // Title include, title exclude ("manager") and employment type all fail: all three are kept.
    expect(outcome.reasons).toHaveLength(3);
    expect(calls).toBe(0);
    expect(await store.applications.get("greenhouse:acme:1001")).toMatchObject({
      status: "filtered_out",
      filterReasons: outcome.reasons,
      revisions: 0,
      approvedRevision: null,
      feedback: null,
      openQuestionIds: [],
    });
    expect(await store.counters.llmSpend("2026-12-15")).toMatchObject({ costUsd: 0 });
  });

  it("stops calling the model once the daily budget is spent, leaving the job for later", async () => {
    const store = await seeded();
    await store.counters.addLlmSpend("2026-12-15", 4.99, 100);
    let calls = 0;
    const { result, log } = evaluate(store, () => {
      calls += 1;
      return fakeScorer(90)(makeJob());
    });
    await expect(result).resolves.toMatchObject({
      outcome: "budget_exhausted",
      spend: { spentUsd: 4.99, limitUsd: 5, usedPercent: 99.8 },
    });
    expect(calls).toBe(0);
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("discovered");
    expect(log.lines.some((l) => l.level === "warn" && l.message.includes("budget"))).toBe(true);
  });

  it("reports the budget status after a call that crosses 80%", async () => {
    const store = await seeded();
    await store.counters.addLlmSpend("2026-12-15", 3.99, 50);
    await expect(evaluate(store, fakeScorer(90)).result).resolves.toMatchObject({
      outcome: "scored",
      budget: "warn",
      spend: { usedPercent: 80.4 },
    });
  });

  it("acts only on a discovered application: a redelivered message is a no-op", async () => {
    const store = await seeded();
    await evaluate(store, fakeScorer(88)).result;
    const before = await store.applications.get("greenhouse:acme:1001");
    let calls = 0;
    const second = await evaluate(store, () => {
      calls += 1;
      return fakeScorer(10)(makeJob());
    }).result;
    expect(second).toMatchObject({ outcome: "stale", status: "tailoring" });
    expect(calls).toBe(0);
    expect(await store.applications.get("greenhouse:acme:1001")).toEqual(before);
  });

  it("drops a message whose job or application is missing", async () => {
    const store = createMemoryStore();
    await expect(evaluate(store, fakeScorer(88)).result).resolves.toMatchObject({
      outcome: "missing",
    });
  });

  it("fails loudly when the posting object is gone (data loss, not a retry loop)", async () => {
    const store = createMemoryStore();
    const job = makeJob();
    await store.jobs.create(job);
    await store.applications.create({
      jobId: job.id,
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
    await expect(evaluate(store, fakeScorer(88)).result).rejects.toBeInstanceOf(
      PostingMissingError,
    );
  });

  it("sends a refusal or unusable output to a human instead of retrying", async () => {
    for (const error of [
      new LlmRefusalError("cyber", null),
      new LlmOutputError("invalid_output"),
    ]) {
      const store = await seeded();
      await expect(evaluate(store, fakeScorer(error)).result).resolves.toMatchObject({
        outcome: "needs_attention",
        error: { kind: error.name },
      });
      expect(await store.applications.get("greenhouse:acme:1001")).toMatchObject({
        status: "needs_attention",
        history: [{ to: "needs_attention", reason: error.name }],
      });
      expect((await store.evaluations.get("greenhouse:acme:1001"))?.error?.kind).toBe(error.name);
    }
  });

  it("throws on a transient failure so the queue retries, without changing status", async () => {
    const store = await seeded();
    const transient = Object.assign(new Error("overloaded"), { name: "InternalServerError" });
    await expect(evaluate(store, fakeScorer(transient)).result).rejects.toBeInstanceOf(
      ScoreFailedError,
    );
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("discovered");
  });

  it("does nothing while the pipeline is paused", async () => {
    const store = await seeded();
    await store.flags.set({ pipelineEnabled: false }, NOW);
    await expect(evaluate(store, fakeScorer(88)).result).resolves.toEqual({ outcome: "paused" });
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("discovered");
  });

  it("uses the store's history for the already-handled and company-cap rules", async () => {
    const store = await seeded();
    // A matching title at the same company, skipped last week.
    const old = makeJob({
      id: "greenhouse:acme:900",
      externalId: "900",
      title: "Senior Software Engineer (Remote)",
    });
    await store.jobs.create(old);
    await store.applications.create({
      jobId: old.id,
      status: "skipped",
      history: [
        { from: "ready_for_review", to: "skipped", at: "2026-12-08T00:00:00Z", actor: "user" },
      ],
      filterReasons: [],
      revisions: 0,
      approvedRevision: null,
      feedback: null,
      openQuestionIds: [],
      lease: null,
      fit: null,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
    });
    await store.counters.recordCompanySubmission(
      "greenhouse",
      "acme",
      "greenhouse:acme:1",
      "2026-12-01T00:00:00Z",
    );
    await store.counters.recordCompanySubmission(
      "greenhouse",
      "acme",
      "greenhouse:acme:2",
      "2026-12-02T00:00:00Z",
    );

    const outcome = await evaluate(store, fakeScorer(90)).result;
    expect(outcome.outcome).toBe("filtered_out");
    if (outcome.outcome !== "filtered_out") return;
    expect(outcome.reasons).toEqual([
      "skipped a matching posting at this company on 2026-12-08",
      "2 of 2 submissions to Acme used in the last 30 days",
    ]);
  });

  it("logs ids, statuses and numbers, never the posting or the score summary text", async () => {
    const store = await seeded();
    const { result, log } = evaluate(store, fakeScorer(88));
    await result;
    const logged = JSON.stringify(log.lines);
    expect(logged).not.toContain("Build payment systems");
    expect(logged).toContain("greenhouse:acme:1001");
  });
});
