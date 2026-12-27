import type { Company, DiscoveryRunResult } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { discoveryFileName, renderRunTable } from "./discover-report.ts";
import { selectCompanies } from "./discover.ts";

const run: DiscoveryRunResult = {
  startedAt: "2026-12-15T12:00:00.000Z",
  finishedAt: "2026-12-15T12:00:42.500Z",
  totalJobs: 12,
  failedCompanies: 1,
  companies: [
    {
      companyName: "Acme",
      ats: "greenhouse",
      token: "acme",
      ok: true,
      jobCount: 12,
      skippedCount: 1,
      durationMs: 812,
      error: null,
    },
    {
      companyName: "Gone Co",
      ats: "lever",
      token: "gone",
      ok: false,
      jobCount: 0,
      skippedCount: 0,
      durationMs: 300,
      error: { kind: "not_found", message: "HTTP 404 for https://x after 1 attempt", status: 404 },
    },
  ],
};

describe("renderRunTable", () => {
  it("prints one row per company with counts and errors, then a summary", () => {
    const text = renderRunTable(run);
    expect(text).toContain("company  ats         jobs   skipped  ms      error");
    expect(text).toContain("Acme     greenhouse  12     1        812");
    expect(text).toContain("Gone Co  lever       -               300     not_found: HTTP 404");
    expect(text.endsWith("12 jobs from 1 of 2 companies in 42.5s; 1 failed")).toBe(true);
  });
});

describe("discoveryFileName", () => {
  it("is filesystem safe and sorts chronologically", () => {
    expect(discoveryFileName("2026-12-15T12:00:00.000Z")).toBe("2026-12-15T12-00-00-000Z.json");
  });
});

describe("selectCompanies", () => {
  const companies: Company[] = [
    {
      name: "Acme",
      ats: "greenhouse",
      token: "acme",
      region: "us",
      priority: "high",
      enabled: true,
    },
    {
      name: "Paused",
      ats: "lever",
      token: "paused",
      region: "us",
      priority: "low",
      enabled: false,
    },
  ];

  it("takes every enabled company by default", () => {
    expect(selectCompanies(companies, undefined).map((c) => c.token)).toEqual(["acme"]);
  });

  it("runs a named company even when it is disabled, matching token or name case-insensitively", () => {
    expect(selectCompanies(companies, "PAUSED")).toEqual([{ ...companies[1], enabled: true }]);
    expect(selectCompanies(companies, "acme").map((c) => c.token)).toEqual(["acme"]);
    expect(selectCompanies(companies, "nobody")).toEqual([]);
  });
});
