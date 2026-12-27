import { describe, expect, it } from "vitest";
import { makeJob, makePreferences } from "../__fixtures__/job.ts";
import { titleExclude, titleInclude } from "./title.ts";

const prefs = makePreferences();

describe("title include", () => {
  it("passes when the title contains a target phrase as whole words", () => {
    expect(titleInclude(makeJob({ title: "Senior Software Engineer, Payments" }), prefs)).toEqual({
      rule: "title_include",
      passed: true,
      reason: null,
    });
    expect(titleInclude(makeJob({ title: "Staff Platform-Engineer" }), prefs).passed).toBe(true);
  });

  it("fails with a reason naming the title when no phrase matches", () => {
    const result = titleInclude(makeJob({ title: "Software Engineering Manager" }), prefs);
    expect(result.passed).toBe(false);
    expect(result.reason).toBe(
      'title "Software Engineering Manager" matches none of your 3 title phrases',
    );
  });

  it("leaves synonyms to the scoring step (no fuzzy matching)", () => {
    expect(titleInclude(makeJob({ title: "Senior Developer" }), prefs).passed).toBe(false);
  });
});

describe("title exclude", () => {
  it("fails when an excluded keyword appears as a whole word", () => {
    const result = titleExclude(makeJob({ title: "Software Engineer Intern" }), prefs);
    expect(result).toEqual({
      rule: "title_exclude",
      passed: false,
      reason: 'title contains "intern"',
    });
    expect(titleExclude(makeJob({ title: "Principal Software Engineer" }), prefs).passed).toBe(
      false,
    );
  });

  it('never reads "Member of Technical Staff" as a staff level', () => {
    const staff = makePreferences({
      roles: {
        ...prefs.roles,
        excludeTitleKeywords: ["staff software engineer", "staff engineer"],
      },
    });
    expect(
      titleExclude(
        makeJob({ title: "Member of Technical Staff (Software Engineer, GPU Infrastructure)" }),
        staff,
      ).passed,
    ).toBe(true);
    expect(
      titleExclude(makeJob({ title: "Staff Software Engineer, Platform" }), staff).passed,
    ).toBe(false);
    expect(
      titleExclude(makeJob({ title: "Sr Staff Software Engineer, Streams" }), staff).passed,
    ).toBe(false);
  });

  it("passes when the keyword is only part of a longer word", () => {
    expect(
      titleExclude(makeJob({ title: "Software Engineer, Internal Tools" }), prefs).passed,
    ).toBe(true);
  });

  it("passes everything when no keywords are configured", () => {
    const none = makePreferences({
      roles: { titles: ["software engineer"], excludeTitleKeywords: [] },
    });
    expect(titleExclude(makeJob({ title: "Software Engineer Intern" }), none).passed).toBe(true);
  });
});
