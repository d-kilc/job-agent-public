import type { FitScore, Job, LlmStepResult } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { NOW, makeJob, makePreferences } from "./__fixtures__/job.ts";
import { evaluateJobs, rankEvaluations, type Scorer } from "./evaluate.ts";

const prefs = makePreferences();

function fakeScorer(scoreOf: (job: Job) => number | Error, dealBreakers: string[] = []): Scorer {
  return (job) => {
    const score = scoreOf(job);
    if (score instanceof Error) return Promise.reject(score);
    const result: LlmStepResult<FitScore> = {
      output: {
        score,
        summary: "s",
        strengths: [],
        gaps: [],
        dealBreakers,
        model: "fake",
        scoredAt: NOW.toISOString(),
      },
      model: "fake",
      promptVersion: "score/test",
      usage: {
        inputTokens: 100,
        outputTokens: 10,
        cacheReadInputTokens: 50,
        cacheCreationInputTokens: 0,
        costUsd: 0.01,
      },
      attempts: 1,
      durationMs: 5,
    };
    return Promise.resolve(result);
  };
}

const jobs = [
  makeJob({ id: "greenhouse:acme:1", externalId: "1", title: "Senior Software Engineer" }),
  makeJob({ id: "greenhouse:acme:2", externalId: "2", title: "Engineering Manager" }), // filtered
  makeJob({ id: "greenhouse:acme:3", externalId: "3", title: "Backend Engineer" }),
  makeJob({ id: "greenhouse:acme:4", externalId: "4", title: "Platform Engineer" }),
];

describe("evaluateJobs", () => {
  it("filters first, scores only the survivors, and applies the policy", async () => {
    const scored: string[] = [];
    const run = await evaluateJobs(jobs, {
      preferences: prefs,
      now: () => NOW,
      source: "test.json",
      scorer: (job) => {
        scored.push(job.externalId);
        return fakeScorer((j) => (j.externalId === "3" ? 55 : 88))(job);
      },
    });
    expect(scored.sort()).toEqual(["1", "3", "4"]);
    expect(run).toMatchObject({
      source: "test.json",
      totalJobs: 4,
      filteredOut: 1,
      scored: 3,
      failed: 0,
      usage: { inputTokens: 300, costUsd: 0.03 },
    });
    const byId = new Map(run.evaluations.map((e) => [e.jobId, e]));
    expect(byId.get("greenhouse:acme:2")).toMatchObject({
      filter: { passed: false },
      fit: null,
      policy: null,
    });
    expect(byId.get("greenhouse:acme:1")?.policy).toMatchObject({ decision: "tailoring" });
    expect(byId.get("greenhouse:acme:3")?.policy).toMatchObject({ decision: "below_threshold" });
    expect(run.evaluations.map((e) => e.jobId)).toEqual(jobs.map((j) => j.id)); // input order kept
  });

  it("honours the limit and reports the rest as passed but unscored", async () => {
    const run = await evaluateJobs(jobs, {
      preferences: prefs,
      now: () => NOW,
      scorer: fakeScorer(() => 80),
      limit: 2,
    });
    expect(run.scored).toBe(2);
    const unscored = run.evaluations.filter((e) => e.filter.passed && e.fit === null);
    expect(unscored.map((e) => e.jobId)).toEqual(["greenhouse:acme:4"]);
  });

  it("records a scoring failure on the job instead of failing the batch", async () => {
    const boom = new Error("model refused");
    boom.name = "LlmRefusalError";
    const run = await evaluateJobs(jobs, {
      preferences: prefs,
      now: () => NOW,
      scorer: fakeScorer((j) => (j.externalId === "3" ? boom : 90)),
    });
    expect(run.failed).toBe(1);
    expect(run.scored).toBe(2);
    const failed = run.evaluations.find((e) => e.jobId === "greenhouse:acme:3");
    expect(failed?.error).toEqual({ kind: "LlmRefusalError", message: "model refused" });
    expect(failed?.fit).toBeNull();
  });

  it("caps deal-breakers through the policy", async () => {
    const run = await evaluateJobs(jobs.slice(0, 1), {
      preferences: prefs,
      now: () => NOW,
      scorer: fakeScorer(() => 95, ["requires clearance"]),
    });
    expect(run.evaluations[0]?.policy).toMatchObject({
      effectiveScore: 40,
      capped: true,
      decision: "below_threshold",
    });
  });

  it("reports progress as each job finishes", async () => {
    const progress: [number, number][] = [];
    await evaluateJobs(jobs, {
      preferences: prefs,
      now: () => NOW,
      scorer: fakeScorer(() => 80),
      onScored: (_e, done, total) => progress.push([done, total]),
    });
    expect(progress).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });
});

describe("rankEvaluations", () => {
  it("orders scored jobs by effective score, then raw score", async () => {
    const run = await evaluateJobs(jobs, {
      preferences: prefs,
      now: () => NOW,
      scorer: (job) =>
        fakeScorer(
          () => ({ "1": 70, "3": 95, "4": 72 })[job.externalId] ?? 0,
          job.externalId === "3" ? ["deal-breaker"] : [],
        )(job),
    });
    expect(rankEvaluations(run.evaluations).map((e) => e.jobId)).toEqual([
      "greenhouse:acme:4",
      "greenhouse:acme:1",
      "greenhouse:acme:3",
    ]);
  });
});
