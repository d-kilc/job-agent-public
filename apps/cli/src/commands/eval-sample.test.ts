import type { Job } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { sampleForEval, seededRandom, toEvalItem, toEvalPosting } from "./eval-sample.ts";

function job(company: string, n: number): Job {
  return {
    id: `greenhouse:${company}:${n}`,
    ats: "greenhouse",
    companyToken: company,
    companyName: company.toUpperCase(),
    externalId: String(n),
    title: `Engineer ${n}`,
    locations: ["Remote - US"],
    workplaceType: "remote",
    employmentType: "full_time",
    department: null,
    postingUrl: `https://boards.greenhouse.io/${company}/jobs/${n}`,
    applyUrl: `https://boards.greenhouse.io/${company}/jobs/${n}#app`,
    descriptionText: "text",
    descriptionHtml: "<p>text</p>",
    compensation: null,
    postedAt: null,
    contentHash: "h",
    firstSeenAt: "2026-12-01T00:00:00Z",
    lastSeenAt: "2026-12-01T00:00:00Z",
  };
}

const candidates = [
  ...Array.from({ length: 10 }, (_, i) => job("acme", i)),
  ...Array.from({ length: 3 }, (_, i) => job("beta", i)),
  job("gamma", 0),
];

describe("sampleForEval", () => {
  it("is deterministic for a seed and differs across seeds", () => {
    const a = sampleForEval(candidates, new Set(), 6, 1).map((j) => j.id);
    const b = sampleForEval(candidates, new Set(), 6, 1).map((j) => j.id);
    const c = sampleForEval(candidates, new Set(), 6, 2).map((j) => j.id);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  it("spreads picks across companies before taking seconds", () => {
    const picked = sampleForEval(candidates, new Set(), 3, 1);
    expect(new Set(picked.map((j) => j.companyToken)).size).toBe(3);
    const six = sampleForEval(candidates, new Set(), 6, 1);
    const counts = new Map<string, number>();
    for (const j of six) counts.set(j.companyToken, (counts.get(j.companyToken) ?? 0) + 1);
    expect(counts.get("gamma")).toBe(1); // only one exists
    expect(counts.get("beta")).toBe(2);
    expect(counts.get("acme")).toBe(3);
  });

  it("skips ids already in the set and stops when candidates run out", () => {
    const existing = new Set(candidates.slice(0, 12).map((j) => j.id));
    const picked = sampleForEval(candidates, existing, 10, 1);
    expect(picked.map((j) => j.id).sort()).toEqual(["greenhouse:beta:2", "greenhouse:gamma:0"]);
  });

  it("seededRandom yields values in [0, 1)", () => {
    const random = seededRandom(42);
    for (let i = 0; i < 100; i++) {
      const v = random();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe("eval set shapes", () => {
  it("items start unlabelled with the context a human needs", () => {
    expect(toEvalItem(job("acme", 1))).toEqual({
      jobId: "greenhouse:acme:1",
      title: "Engineer 1",
      company: "ACME",
      url: "https://boards.greenhouse.io/acme/jobs/1",
      label: null,
    });
  });

  it("stored postings drop the HTML but keep the text", () => {
    const stored = toEvalPosting(job("acme", 1));
    expect(stored.descriptionHtml).toBe("");
    expect(stored.descriptionText).toBe("text");
  });
});
