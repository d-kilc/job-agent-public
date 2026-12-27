import { FilterRuleId } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { NOW, makeJob, makePreferences } from "../__fixtures__/job.ts";
import { runFilters } from "./index.ts";

const prefs = makePreferences();

describe("runFilters", () => {
  it("runs every rule once, in the documented order", () => {
    const outcome = runFilters(makeJob(), prefs);
    expect(outcome.passed).toBe(true);
    expect(outcome.reasons).toEqual([]);
    expect(outcome.results.map((r) => r.rule)).toEqual(FilterRuleId.options);
  });

  it("collects every failing reason, not just the first", () => {
    const job = makeJob({
      title: "Engineering Manager",
      employmentType: "contract",
      compensation: { min: 50000, max: 90000, currency: "USD", interval: "year", raw: null },
    });
    const outcome = runFilters(job, prefs);
    expect(outcome.passed).toBe(false);
    expect(outcome.reasons).toEqual([
      'title "Engineering Manager" matches none of your 3 title phrases',
      'title contains "manager"',
      "contract role",
      "pay tops out at USD 90,000/yr, below your USD 150,000 floor",
    ]);
  });

  it("feeds the history rules from the context", () => {
    const outcome = runFilters(makeJob(), prefs, {
      handled: [
        {
          companyToken: "acme",
          title: "Senior Software Engineer",
          status: "skipped",
          handledAt: "2026-12-01T00:00:00Z",
        },
      ],
      submissionsLast30Days: (token) => (token === "acme" ? 2 : 0),
      now: NOW,
    });
    expect(outcome.results.filter((r) => !r.passed).map((r) => r.rule)).toEqual([
      "already_handled",
      "company_cap",
    ]);
  });
});
