import { readFileSync } from "node:fs";
import { Job, type Company } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { leverClient, leverPostingsUrl } from "./client.ts";
import { normalizeLeverPosting } from "./normalize.ts";
import { LeverPosting, LeverPostingsResponse } from "./schema.ts";

const fixture = JSON.parse(
  readFileSync(new URL("./__fixtures__/postings.json", import.meta.url), "utf8"),
) as unknown[];
const company: Company = {
  name: "Acme",
  ats: "lever",
  token: "acme",
  region: "us",
  priority: "normal",
  enabled: true,
};
const now = new Date("2026-12-15T12:00:00Z");
const raw = fixture.map((posting) => LeverPosting.parse(posting));
const jobs = raw.map((posting) => normalizeLeverPosting(posting, company, now));

describe("Lever contract (real payload fixture)", () => {
  it("accepts the bare array response and every posting", () => {
    expect(LeverPostingsResponse.parse(fixture)).toHaveLength(3);
    for (const job of jobs) expect(Job.safeParse(job).success).toBe(true);
  });

  it("uses salaryRange when present, with its currency and interval", () => {
    expect(jobs[0]?.compensation).toEqual({
      min: 184_000,
      max: 276_000,
      currency: "PLN",
      interval: "year",
      raw: null,
    });
    expect(jobs[1]?.compensation).toMatchObject({ min: 110_000, max: 180_000, currency: "USD" });
  });

  it("maps workplaceType, commitment, locations, department and createdAt", () => {
    expect(jobs.map((j) => j.workplaceType)).toEqual(["hybrid", "remote", "hybrid"]);
    expect(jobs.map((j) => j.employmentType)).toEqual(["full_time", "full_time", "full_time"]);
    expect(jobs[0]?.locations).toEqual(["Krakow"]);
    expect(jobs[1]?.locations).toEqual(["NYC, SF, Remote"]);
    expect(jobs[0]?.department).toBe("Development");
    expect(jobs[0]?.postedAt).toBe("2026-05-01T13:55:55.612Z");
    expect(jobs[2]?.postingUrl).toMatch(/^https:\/\/jobs\.lever\.co\/palantir\//);
    expect(jobs[2]?.applyUrl).toMatch(/\/apply$/);
  });

  it("reassembles opening, lists and closing into one sanitised document", () => {
    const [first] = jobs;
    expect(first?.descriptionHtml).toContain("<h3>What your day could consist of:</h3><ul>");
    expect(first?.descriptionText).toContain("What your day could consist of:\n\n- Architect");
    expect(first?.descriptionHtml).not.toMatch(/<(script|style|img)/);
  });

  it("gives null compensation when there is no range anywhere", () => {
    expect(jobs[2]?.compensation).toBeNull();
  });

  it("is deterministic across runs", () => {
    const again = raw.map((p) =>
      normalizeLeverPosting(p, company, new Date("2027-01-01T00:00:00Z")),
    );
    expect(again.map((j) => [j.id, j.contentHash])).toEqual(jobs.map((j) => [j.id, j.contentHash]));
  });
});

describe("Lever edge cases", () => {
  const minimal = {
    id: "8fb1615c-34bf-47c4-a1d1-b7b2f836bbd3",
    text: "Thing",
    hostedUrl: "https://jobs.lever.co/acme/8fb1615c-34bf-47c4-a1d1-b7b2f836bbd3",
    applyUrl: "https://jobs.lever.co/acme/8fb1615c-34bf-47c4-a1d1-b7b2f836bbd3/apply",
  };

  it("handles missing categories, lists, description and dates", () => {
    const job = normalizeLeverPosting(LeverPosting.parse(minimal), company, now);
    expect(job.locations).toEqual([]);
    expect(job.workplaceType).toBe("unknown");
    expect(job.employmentType).toBe("unknown");
    expect(job.compensation).toBeNull();
    expect(job.postedAt).toBeNull();
    expect(job.descriptionText).toBe("");
    expect(Job.safeParse(job).success).toBe(true);
  });

  it("falls back to the closing text for pay and to inference for 'unspecified' workplace", () => {
    const job = normalizeLeverPosting(
      LeverPosting.parse({
        ...minimal,
        workplaceType: "unspecified",
        categories: { location: "Remote - US", commitment: "Contract" },
        additionalPlain: "The pay range is $50 - $70 per hour.",
      }),
      company,
      now,
    );
    expect(job.workplaceType).toBe("remote");
    expect(job.employmentType).toBe("contract");
    expect(job.compensation).toMatchObject({ min: 50, max: 70, interval: "hour" });
  });

  it("uses the EU host for EU sites", () => {
    expect(leverPostingsUrl({ ...company, region: "eu" })).toBe(
      "https://api.eu.lever.co/v0/postings/acme?mode=json",
    );
  });
});

describe("Lever client", () => {
  it("rejects a payload that is not an array as a board-level schema error", async () => {
    const fetchImpl = (() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: "nope" }), { status: 200 }),
      )) as typeof fetch;
    await expect(
      leverClient.listJobs(company, { fetch: fetchImpl, now: () => now }),
    ).rejects.toThrow(/unexpected payload/);
  });
});
