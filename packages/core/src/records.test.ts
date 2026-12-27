import { describe, expect, it } from "vitest";
import { DEFAULT_FLAGS, DiscoveryRunRecord, Flags, JobRecord, isoDay } from "./records.ts";

describe("records", () => {
  it("keeps submissions off until the owner turns them on", () => {
    expect(Flags.parse(DEFAULT_FLAGS)).toMatchObject({
      pipelineEnabled: true,
      submissionsEnabled: false,
    });
  });

  it("keys days in UTC", () => {
    expect(isoDay(new Date("2026-12-15T23:59:59-05:00"))).toBe("2026-12-16");
  });

  it("stores a job with its miss count and without its descriptions", () => {
    expect(() => JobRecord.parse({ missedRuns: -1 })).toThrow();
    expect(JobRecord.shape).not.toHaveProperty("descriptionText");
    expect(JobRecord.shape).not.toHaveProperty("descriptionHtml");
  });

  it("rejects a run record without stage counts", () => {
    const result = DiscoveryRunRecord.safeParse({
      startedAt: "2026-12-15T00:00:00Z",
      finishedAt: "2026-12-15T00:01:00Z",
      companies: [],
      totalJobs: 0,
      failedCompanies: 0,
    });
    expect(result.success).toBe(false);
  });
});
