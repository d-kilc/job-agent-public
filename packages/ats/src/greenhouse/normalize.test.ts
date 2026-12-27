import { readFileSync } from "node:fs";
import { Job, type Company } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { greenhouseClient, greenhouseJobsUrl } from "./client.ts";
import { normalizeGreenhouseJob } from "./normalize.ts";
import { GreenhouseJob, GreenhouseJobsResponse } from "./schema.ts";

const fixture = JSON.parse(
  readFileSync(new URL("./__fixtures__/jobs.json", import.meta.url), "utf8"),
) as { jobs: unknown[] };
const company: Company = {
  name: "Acme",
  ats: "greenhouse",
  token: "acme",
  region: "us",
  priority: "normal",
  enabled: true,
};
const now = new Date("2026-12-15T12:00:00Z");
const rawJobs = fixture.jobs.map((job) => GreenhouseJob.parse(job));
const jobs = rawJobs.map((job) => normalizeGreenhouseJob(job, company, now));

describe("Greenhouse contract (real payload fixture)", () => {
  it("accepts the list response and every job", () => {
    expect(GreenhouseJobsResponse.parse(fixture).jobs).toHaveLength(3);
    expect(rawJobs).toHaveLength(3);
  });

  it("normalises to valid Jobs", () => {
    for (const job of jobs) expect(Job.safeParse(job).success).toBe(true);
    expect(jobs.map((job) => job.id)).toEqual([
      "greenhouse:acme:8148187",
      "greenhouse:acme:8400299",
      "greenhouse:acme:5456619008",
    ]);
  });

  it("unescapes entity-escaped content, sanitises it and extracts text", () => {
    const [first] = jobs;
    expect(first?.descriptionHtml.startsWith("<p><strong>Description</strong></p>")).toBe(true);
    expect(first?.descriptionHtml).not.toContain("&lt;");
    expect(first?.descriptionText.startsWith("Description\n\nSprout Social is looking")).toBe(true);
    expect(first?.descriptionText).not.toMatch(/<\/?[a-z]+>/);
  });

  it("merges location and offices, splitting on pipes", () => {
    expect(jobs[0]?.locations).toEqual(["Chicago, IL", "Remote - US"]);
    expect(jobs[2]?.locations).toEqual(["San Francisco, CA", "Seattle, WA"]);
  });

  it("infers workplace type from offices, or takes it from Location Type metadata", () => {
    expect(jobs[0]?.workplaceType).toBe("remote");
    expect(jobs[2]?.workplaceType).toBe("onsite");
  });

  it("parses pay-transparency ranges out of the content", () => {
    expect(jobs[0]?.compensation).toEqual({
      min: 149_600,
      max: 187_000,
      currency: "USD",
      interval: "year",
      raw: "$149,600 – $187,000",
    });
    expect(jobs[2]?.compensation).toMatchObject({ min: 190_000, max: 235_000, currency: "USD" });
  });

  it("maps dates, department, urls and trims the title", () => {
    expect(jobs[1]?.title).toBe("GTM AI Engineer");
    expect(jobs[0]?.postedAt).toBe("2026-09-04T15:12:29.000Z");
    expect(jobs[0]?.department).toBe("Sales");
    expect(jobs[0]?.postingUrl).toBe(
      "https://sproutsocial.com/careers/open-positions/8148187/?gh_jid=8148187",
    );
    expect(jobs[0]?.applyUrl).toBe("https://job-boards.greenhouse.io/acme/jobs/8148187");
    expect(jobs[0]?.employmentType).toBe("unknown");
  });

  it("is deterministic: same input, same ids and content hashes", () => {
    const again = rawJobs.map((job) =>
      normalizeGreenhouseJob(job, company, new Date("2027-01-01T00:00:00Z")),
    );
    expect(again.map((j) => [j.id, j.contentHash])).toEqual(jobs.map((j) => [j.id, j.contentHash]));
  });
});

describe("Greenhouse edge cases", () => {
  const minimal = {
    id: 1,
    title: "Thing",
    location: { name: "" },
    absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1",
    content: "",
  };

  it("handles no location, no offices, no metadata and empty content", () => {
    const job = normalizeGreenhouseJob(GreenhouseJob.parse(minimal), company, now);
    expect(job.locations).toEqual([]);
    expect(job.workplaceType).toBe("unknown");
    expect(job.compensation).toBeNull();
    expect(job.postedAt).toBeNull();
    expect(job.department).toBeNull();
    expect(Job.safeParse(job).success).toBe(true);
  });

  it("reads hybrid from a Remote metadata field and the EU host from the region", () => {
    const raw = GreenhouseJob.parse({
      ...minimal,
      location: { name: "London" },
      metadata: [{ name: "Remote", value: "Hybrid", value_type: "single_select" }],
    });
    const job = normalizeGreenhouseJob(raw, { ...company, region: "eu" }, now);
    expect(job.workplaceType).toBe("hybrid");
    expect(job.applyUrl).toBe("https://job-boards.eu.greenhouse.io/acme/jobs/1");
    expect(greenhouseJobsUrl({ ...company, region: "eu" })).toBe(
      "https://boards-api.eu.greenhouse.io/v1/boards/acme/jobs?content=true",
    );
  });

  it("rejects a posting without an id", () => {
    expect(GreenhouseJob.safeParse({ ...minimal, id: undefined }).success).toBe(false);
  });
});

describe("Greenhouse client", () => {
  it("fetches the board, skips bad postings and keeps the rest", async () => {
    const payload = { jobs: [...fixture.jobs, { id: "not-a-number" }], meta: { total: 4 } };
    const calls: string[] = [];
    const fetchImpl = ((url: string | URL | Request) => {
      calls.push(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
      return Promise.resolve(new Response(JSON.stringify(payload), { status: 200 }));
    }) as typeof fetch;
    const result = await greenhouseClient.listJobs(company, { fetch: fetchImpl, now: () => now });
    expect(calls).toEqual(["https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true"]);
    expect(result.jobs).toHaveLength(3);
    expect(result.skipped).toBe(1);
  });
});
