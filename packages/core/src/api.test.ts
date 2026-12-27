import { describe, expect, it } from "vitest";
import {
  ArtifactKey,
  FlagsPatch,
  JobsQuery,
  ManualStatus,
  ManualStatusRequest,
  PAGE_LIMIT_MAX,
  PROMOTABLE_STATUSES,
  isArtifactKey,
} from "./api.ts";
import { ApplicationStatus, canTransition } from "./application.ts";

describe("manual status changes", () => {
  it("never reach approved or submitting by hand (invariant 2)", () => {
    for (const to of ["approved", "submitting", "tailoring", "ready_for_review", "discovered"]) {
      expect(ManualStatusRequest.safeParse({ to }).success).toBe(false);
    }
  });

  it("cover the outcomes you learn about outside the system", () => {
    expect(ManualStatus.options).toEqual([
      "submitted",
      "interviewing",
      "offer",
      "rejected",
      "withdrawn",
    ]);
  });

  it("trims and bounds the reason", () => {
    expect(ManualStatusRequest.parse({ to: "rejected", reason: "  form email  " }).reason).toBe(
      "form email",
    );
    expect(ManualStatusRequest.safeParse({ to: "rejected", reason: "x".repeat(501) }).success).toBe(
      false,
    );
  });
});

describe("promotion", () => {
  it("is allowed by the transition table from every promotable status", () => {
    for (const from of PROMOTABLE_STATUSES) expect(canTransition(from, "tailoring")).toBe(true);
  });
});

describe("artifact keys", () => {
  it.each([
    "jobs/greenhouse/acme/4012345/posting.json",
    "jobs/lever/acme/abc-123/rev-1/resume.pdf",
    "jobs/ashby/acme/x/attempts/2026-12-15T10:00:00Z/before-submit.png",
  ])("accepts %s", (key) => {
    expect(isArtifactKey(key)).toBe(true);
    expect(ArtifactKey.safeParse(key).success).toBe(true);
  });

  it.each([
    "config/profile.yaml",
    "jobs",
    "jobs/",
    "jobs//posting.json",
    "jobs/../config/profile.yaml",
    "jobs/./posting.json",
    "jobsx/posting.json",
    "/jobs/greenhouse/acme/1/posting.json",
    "inbox/raw/abc",
    "jobs/greenhouse/acme/1/post\ning.json",
    "jobs\\greenhouse",
  ])("refuses %j", (key) => {
    expect(isArtifactKey(key)).toBe(false);
    expect(ArtifactKey.safeParse(key).success).toBe(false);
  });
});

describe("list queries", () => {
  it("needs a status or a company for jobs", () => {
    expect(JobsQuery.safeParse({}).success).toBe(false);
    expect(JobsQuery.parse({ status: "below_threshold" }).limit).toBe(50);
    expect(JobsQuery.parse({ company: "acme" }).company).toBe("acme");
  });

  it("coerces and caps the page size", () => {
    expect(JobsQuery.parse({ status: "tailoring", limit: "20" }).limit).toBe(20);
    expect(JobsQuery.safeParse({ status: "tailoring", limit: PAGE_LIMIT_MAX + 1 }).success).toBe(
      false,
    );
    expect(JobsQuery.safeParse({ status: "tailoring", limit: "0" }).success).toBe(false);
  });

  it("accepts every application status", () => {
    for (const status of ApplicationStatus.options) {
      expect(JobsQuery.safeParse({ status }).success).toBe(true);
    }
  });
});

describe("flags patch", () => {
  it("rejects an empty patch and unknown switches", () => {
    expect(FlagsPatch.safeParse({}).success).toBe(false);
    expect(FlagsPatch.parse({ submissionsEnabled: true })).toEqual({ submissionsEnabled: true });
    expect(FlagsPatch.parse({ pipelineEnabled: false, updatedAt: "x" })).toEqual({
      pipelineEnabled: false,
    });
  });
});
