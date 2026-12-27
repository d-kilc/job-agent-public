import { describe, expect, it } from "vitest";
import { NOW, makeJob, makePreferences } from "../__fixtures__/job.ts";
import { alreadyHandled, companyCap, type HandledPosting } from "./history.ts";

const job = makeJob({ title: "Senior Software Engineer (Remote)" });
const handled = (over: Partial<HandledPosting>): HandledPosting => ({
  companyToken: "acme",
  title: "Senior Software Engineer - Hybrid",
  status: "submitted",
  handledAt: "2026-11-20T00:00:00Z",
  ...over,
});

describe("already handled", () => {
  it("rejects a repost handled within 60 days, naming what happened", () => {
    const result = alreadyHandled(job, [handled({})], NOW);
    expect(result.passed).toBe(false);
    expect(result.reason).toBe("submitted a matching posting at this company on 2026-11-20");
    expect(alreadyHandled(job, [handled({ status: "skipped" })], NOW).passed).toBe(false);
  });

  it("passes when the earlier handling is older than 60 days", () => {
    expect(alreadyHandled(job, [handled({ handledAt: "2026-10-01T00:00:00Z" })], NOW).passed).toBe(
      true,
    );
  });

  it("passes a different title or a different company", () => {
    expect(alreadyHandled(job, [handled({ title: "Software Engineer" })], NOW).passed).toBe(true);
    expect(alreadyHandled(job, [handled({ companyToken: "other" })], NOW).passed).toBe(true);
  });

  it("passes with no history (the local default)", () => {
    expect(alreadyHandled(job, [], NOW)).toEqual({
      rule: "already_handled",
      passed: true,
      reason: null,
    });
  });
});

describe("company cap", () => {
  const prefs = makePreferences(); // 2 per 30 days

  it("rejects once the cap is used up", () => {
    const result = companyCap(job, prefs, 2);
    expect(result.passed).toBe(false);
    expect(result.reason).toBe("2 of 2 submissions to Acme used in the last 30 days");
  });

  it("passes while allowance remains", () => {
    expect(companyCap(job, prefs, 1).passed).toBe(true);
    expect(companyCap(job, prefs, 0).passed).toBe(true);
  });
});
