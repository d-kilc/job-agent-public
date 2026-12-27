import { DiscoveryRunResult, type Company, type Job } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { BoardSchemaError } from "./board.ts";
import { discoverAll, mapWithConcurrency } from "./discover.ts";
import { AtsHttpError } from "./http.ts";
import type { DiscoveryClient } from "./types.ts";

const company = (name: string, ats: Company["ats"], enabled = true): Company => ({
  name,
  ats,
  token: name.toLowerCase(),
  region: "us",
  priority: "normal",
  enabled,
});

const fakeJob = (c: Company, n: number): Job => ({
  id: `${c.ats}:${c.token}:${n}`,
  ats: c.ats,
  companyToken: c.token,
  companyName: c.name,
  externalId: String(n),
  title: `Job ${n}`,
  locations: [],
  workplaceType: "unknown",
  employmentType: "unknown",
  department: null,
  postingUrl: "https://x.test/j",
  applyUrl: "https://x.test/j/apply",
  descriptionText: "",
  descriptionHtml: "",
  compensation: null,
  postedAt: null,
  contentHash: "h",
  firstSeenAt: "2026-12-15T12:00:00.000Z",
  lastSeenAt: "2026-12-15T12:00:00.000Z",
});

const clientReturning = (count: number, skipped = 0): DiscoveryClient => ({
  listJobs: (c) =>
    Promise.resolve({
      jobs: Array.from({ length: count }, (_, i) => fakeJob(c, i)),
      skipped,
    }),
});
const clientThrowing = (error: unknown): DiscoveryClient => ({
  listJobs: () => Promise.reject(error instanceof Error ? error : new Error(String(error))),
});

let tick = 0;
const deps = {
  fetch: (() => Promise.reject(new Error("no network in tests"))) as typeof fetch,
  now: () => new Date(Date.UTC(2026, 11, 15, 12, 0, tick++)),
};

describe("discoverAll", () => {
  it("isolates failures per company and classifies them", async () => {
    const companies = [
      company("Good", "greenhouse"),
      company("Gone", "lever"),
      company("Odd", "ashby"),
      company("Off", "greenhouse", false),
    ];
    const { run, jobs } = await discoverAll(companies, deps, {
      clients: {
        greenhouse: clientReturning(2, 1),
        lever: clientThrowing(new AtsHttpError("not_found", "https://x", 1, 404)),
        ashby: clientThrowing(new BoardSchemaError("https://y", "jobs: expected array")),
      },
    });
    expect(DiscoveryRunResult.safeParse(run).success).toBe(true);
    expect(run.companies.map((c) => [c.companyName, c.ok, c.error?.kind ?? null])).toEqual([
      ["Good", true, null],
      ["Gone", false, "not_found"],
      ["Odd", false, "schema"],
    ]);
    expect(run.companies[0]).toMatchObject({ jobCount: 2, skippedCount: 1 });
    expect(run.companies[1]?.error).toMatchObject({ status: 404 });
    expect(run.totalJobs).toBe(2);
    expect(run.failedCompanies).toBe(2);
    expect(jobs.map((j) => j.id)).toEqual(["greenhouse:good:0", "greenhouse:good:1"]);
  });

  it("hands each company's jobs to onCompany and keeps none when it is given", async () => {
    const handed: [string, boolean, string[]][] = [];
    const { run, jobs } = await discoverAll(
      [company("Good", "greenhouse"), company("Gone", "lever")],
      deps,
      {
        clients: {
          greenhouse: clientReturning(2, 0),
          lever: clientThrowing(new AtsHttpError("not_found", "https://x", 1, 404)),
        },
        onCompany: (result, list) => {
          handed.push([result.companyName, result.ok, list.map((j) => j.id)]);
          return Promise.resolve();
        },
      },
    );
    expect(jobs).toEqual([]);
    expect(run.totalJobs).toBe(2);
    expect(handed.sort((a, b) => a[0].localeCompare(b[0]))).toEqual([
      ["Gone", false, []],
      ["Good", true, ["greenhouse:good:0", "greenhouse:good:1"]],
    ]);
  });

  it("treats unexpected exceptions as unknown errors instead of failing the run", async () => {
    const { run } = await discoverAll([company("Bug", "lever")], deps, {
      clients: { lever: clientThrowing(new TypeError("boom")) },
    });
    expect(run.companies[0]?.error).toEqual({ kind: "unknown", message: "boom" });
  });

  it("runs at most four companies at once", async () => {
    let inFlight = 0;
    let peak = 0;
    const slow: DiscoveryClient = {
      listJobs: async (c) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return { jobs: [fakeJob(c, 1)], skipped: 0 };
      },
    };
    const companies = Array.from({ length: 10 }, (_, i) => company(`C${i}`, "greenhouse"));
    const { run } = await discoverAll(companies, deps, { clients: { greenhouse: slow } });
    expect(peak).toBe(4);
    expect(run.totalJobs).toBe(10);
    expect(run.companies.map((c) => c.companyName)).toEqual(companies.map((c) => c.name));
  });
});

describe("mapWithConcurrency", () => {
  it("preserves order and handles an empty list", async () => {
    expect(await mapWithConcurrency([3, 1, 2], 2, (n) => Promise.resolve(n * 2))).toEqual([
      6, 2, 4,
    ]);
    expect(await mapWithConcurrency([], 4, () => Promise.resolve(1))).toEqual([]);
  });
});
