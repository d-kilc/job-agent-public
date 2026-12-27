import type { EvaluationRun, JobEvaluation } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import {
  evaluationFileName,
  filterCounts,
  renderFilterSummary,
  renderRankedTable,
  renderUsageSummary,
  whyLine,
} from "./evaluate-report.ts";

function evaluation(over: Partial<JobEvaluation> & { jobId: string }): JobEvaluation {
  return {
    title: "Senior Software Engineer",
    companyName: "Acme",
    postingUrl: "https://example.com/1",
    filter: { passed: true, reasons: [], results: [] },
    fit: null,
    policy: null,
    step: null,
    error: null,
    ...over,
  };
}

const fit = (score: number, dealBreakers: string[] = [], gaps: string[] = []) => ({
  score,
  summary: "s",
  strengths: ["Strong TypeScript background"],
  gaps,
  dealBreakers,
  model: "claude-opus-5-5",
  scoredAt: "2026-12-15T12:00:00Z",
});

const run: EvaluationRun = {
  startedAt: "2026-12-15T12:00:00.000Z",
  finishedAt: "2026-12-15T12:00:30.000Z",
  source: "d.json",
  totalJobs: 4,
  filteredOut: 1,
  scored: 2,
  failed: 1,
  usage: {
    inputTokens: 2000,
    outputTokens: 800,
    cacheReadInputTokens: 6000,
    cacheCreationInputTokens: 0,
    costUsd: 0.05,
  },
  evaluations: [
    evaluation({
      jobId: "greenhouse:acme:1",
      fit: fit(88, [], ["No Go experience"]),
      policy: { effectiveScore: 88, capped: false, threshold: 70, decision: "tailoring" },
    }),
    evaluation({
      jobId: "greenhouse:acme:2",
      title: "Staff Engineer",
      fit: fit(95, ["Requires an active security clearance"]),
      policy: { effectiveScore: 40, capped: true, threshold: 70, decision: "below_threshold" },
    }),
    evaluation({
      jobId: "greenhouse:acme:3",
      title: "Engineering Manager",
      filter: {
        passed: false,
        reasons: ['title contains "manager"'],
        results: [
          { rule: "title_include", passed: false, reason: "x" },
          { rule: "title_exclude", passed: false, reason: 'title contains "manager"' },
        ],
      },
    }),
    evaluation({
      jobId: "greenhouse:acme:4",
      title: "Platform Engineer",
      error: { kind: "LlmRefusalError", message: "model refused the request" },
    }),
  ],
};

describe("evaluate report", () => {
  it("names the file after the start time", () => {
    expect(evaluationFileName("2026-12-15T12:00:00.000Z")).toBe("2026-12-15T12-00-00-000Z.json");
  });

  it("counts rejections per rule", () => {
    expect(filterCounts(run)).toEqual({ title_include: 1, title_exclude: 1 });
    expect(renderFilterSummary(run)).toContain("4 jobs, 1 filtered out, 3 passed the filters");
  });

  it("ranks scored jobs, marks caps, and lists failures", () => {
    const table = renderRankedTable(run);
    const lines = table.split("\n");
    expect(lines[1]).toMatch(/^1 {3}88 {5}tailoring {7}Senior Software Engineer/);
    expect(lines[2]).toMatch(/^2 {3}40\* {4}below_threshold Staff Engineer/);
    expect(lines[2]).toContain("deal-breaker: Requires an active security clearance");
    expect(table).toContain("1 failed to score:");
    expect(table).toContain("Platform Engineer @ Acme: LlmRefusalError model refused the request");
  });

  it("explains a row by deal-breaker, then gap, then strength", () => {
    expect(
      whyLine(evaluation({ jobId: "greenhouse:acme:1", fit: fit(88, [], ["No Go experience"]) })),
    ).toBe("gap: No Go experience");
    expect(whyLine(evaluation({ jobId: "greenhouse:acme:9", fit: fit(90) }))).toBe(
      "Strong TypeScript background",
    );
    expect(whyLine(evaluation({ jobId: "greenhouse:acme:9" }))).toBe("");
  });

  it("summarises cost per scored job and the cache share", () => {
    expect(renderUsageSummary(run)).toBe(
      "2 scored, 1 failed in 30.0s; $0.050 total, $0.0250 per scored job; 3 calls, 8000 input tokens (75% cache reads), 800 output tokens",
    );
  });

  it("says so when nothing was scored", () => {
    expect(renderRankedTable({ ...run, evaluations: [], scored: 0, failed: 0 })).toBe(
      "no jobs were scored",
    );
  });
});
