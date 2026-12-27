import { readFileSync } from "node:fs";
import { Job, type Company } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { ashbyClient, ashbyJobsUrl } from "./client.ts";
import { normalizeAshbyJob } from "./normalize.ts";
import { AshbyJob, AshbyJobsResponse } from "./schema.ts";

const fixture = JSON.parse(
  readFileSync(new URL("./__fixtures__/jobs.json", import.meta.url), "utf8"),
) as { jobs: unknown[] };
const company: Company = {
  name: "Acme",
  ats: "ashby",
  token: "acme",
  region: "us",
  priority: "normal",
  enabled: true,
};
const now = new Date("2026-12-15T12:00:00Z");
const raw = fixture.jobs.map((job) => AshbyJob.parse(job));
const jobs = raw.map((job) => normalizeAshbyJob(job, company, now));

describe("Ashby contract (real payload fixture)", () => {
  it("accepts the response and normalises every listed job", () => {
    expect(AshbyJobsResponse.parse(fixture).jobs).toHaveLength(2);
    for (const job of jobs) {
      expect(job).not.toBeNull();
      expect(Job.safeParse(job).success).toBe(true);
    }
  });

  it("takes the salary component of the compensation summary", () => {
    expect(jobs[0]?.compensation).toEqual({
      min: 230_000,
      max: 240_000,
      currency: "USD",
      interval: "year",
      raw: "$230K – $240K • Offers Equity • Offers Commission",
    });
    expect(jobs[1]?.compensation).toBeNull();
  });

  it("includes secondary locations (objects, not strings) and maps the enums", () => {
    expect(jobs[0]?.locations).toEqual([
      "San Francisco, CA",
      "US - Remote",
      "New York, NY",
      "Atlanta, GA",
    ]);
    expect(jobs[0]?.workplaceType).toBe("onsite");
    expect(jobs[1]?.workplaceType).toBe("remote");
    expect(jobs.map((j) => j?.employmentType)).toEqual(["full_time", "full_time"]);
    expect(jobs[0]?.department).toBe("Sales");
    expect(jobs[0]?.postedAt).toBe("2024-01-28T00:45:22.039Z");
    expect(jobs[0]?.applyUrl).toMatch(/\/application$/);
  });

  it("prefers descriptionPlain for text and sanitises descriptionHtml", () => {
    expect(jobs[1]?.descriptionText.startsWith("At Linear, we're building")).toBe(true);
    expect(jobs[1]?.descriptionHtml.startsWith("<p>At Linear")).toBe(true);
  });

  it("is deterministic across runs", () => {
    const again = raw.map((j) => normalizeAshbyJob(j, company, new Date("2027-01-01T00:00:00Z")));
    expect(again.map((j) => [j?.id, j?.contentHash])).toEqual(
      jobs.map((j) => [j?.id, j?.contentHash]),
    );
  });
});

describe("Ashby edge cases", () => {
  const minimal = {
    id: "8fb1615c-34bf-47c4-a1d1-b7b2f836bbd3",
    title: "Thing",
    jobUrl: "https://jobs.ashbyhq.com/acme/8fb1615c-34bf-47c4-a1d1-b7b2f836bbd3",
    applyUrl: "https://jobs.ashbyhq.com/acme/8fb1615c-34bf-47c4-a1d1-b7b2f836bbd3/application",
  };

  it("skips unlisted jobs", () => {
    expect(
      normalizeAshbyJob(AshbyJob.parse({ ...minimal, isListed: false }), company, now),
    ).toBeNull();
  });

  it("handles missing location, compensation, description and dates", () => {
    const job = normalizeAshbyJob(AshbyJob.parse(minimal), company, now);
    expect(job?.locations).toEqual([]);
    expect(job?.workplaceType).toBe("unknown");
    expect(job?.compensation).toBeNull();
    expect(job?.postedAt).toBeNull();
    expect(job?.descriptionText).toBe("");
    expect(Job.safeParse(job).success).toBe(true);
  });

  it("falls back to isRemote and htmlToText, and ignores a compensation summary with no salary row", () => {
    const job = normalizeAshbyJob(
      AshbyJob.parse({
        ...minimal,
        isRemote: true,
        descriptionHtml: "<p>Hello <b>there</b></p>",
        compensation: {
          compensationTierSummary: "Offers Equity",
          summaryComponents: [{ compensationType: "EquityPercentage", interval: "NONE" }],
        },
      }),
      company,
      now,
    );
    expect(job?.workplaceType).toBe("remote");
    expect(job?.descriptionText).toBe("Hello there");
    expect(job?.compensation).toBeNull();
  });
});

describe("Ashby client", () => {
  it("requests compensation and excludes unlisted jobs from the count", async () => {
    const payload = {
      jobs: [
        ...fixture.jobs,
        { ...(fixture.jobs[0] as Record<string, unknown>), id: "x", isListed: false },
      ],
    };
    const calls: string[] = [];
    const fetchImpl = ((url: string | URL | Request) => {
      calls.push(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
      return Promise.resolve(new Response(JSON.stringify(payload), { status: 200 }));
    }) as typeof fetch;
    const result = await ashbyClient.listJobs(company, { fetch: fetchImpl, now: () => now });
    expect(calls).toEqual([ashbyJobsUrl(company)]);
    expect(calls[0]).toContain("includeCompensation=true");
    expect(result.jobs).toHaveLength(2);
    expect(result.skipped).toBe(0);
  });
});
