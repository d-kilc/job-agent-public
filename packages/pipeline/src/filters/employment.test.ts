import { describe, expect, it } from "vitest";
import { makeJob } from "../__fixtures__/job.ts";
import { employmentType } from "./employment.ts";

describe("employment type", () => {
  it.each(["internship", "temporary", "contract"] as const)("rejects %s roles", (type) => {
    const result = employmentType(makeJob({ employmentType: type }));
    expect(result.passed).toBe(false);
    expect(result.reason).toBe(`${type} role`);
  });

  it.each(["full_time", "part_time", "unknown"] as const)("passes %s (unknown passes)", (type) => {
    expect(employmentType(makeJob({ employmentType: type }))).toEqual({
      rule: "employment_type",
      passed: true,
      reason: null,
    });
  });
});
