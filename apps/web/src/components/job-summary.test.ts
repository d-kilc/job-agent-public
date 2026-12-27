import { describe, expect, it } from "vitest";
import { SUMMARY_MAX_CHARS, summarizePosting } from "./job-summary.ts";

const COMPANY =
  "Acme is the leading platform for payments, trusted by thousands of businesses around the world.";
const ROLE =
  "Own the ledger service end to end and help the payments team ship it safely to production.";

describe("summarizePosting", () => {
  it("takes the paragraph under a role heading, not the company introduction", () => {
    expect(summarizePosting(`About Acme\n\n${COMPANY}\n\nAbout the role\n\n${ROLE}`)).toBe(ROLE);
    expect(summarizePosting(`${COMPANY}\n\nWhat you’ll do:\n${ROLE}`)).toBe(ROLE);
  });

  it("falls back to a sentence about the job, then to the first paragraph", () => {
    const seeking = "Acme is seeking a senior engineer to build its payment systems in TypeScript.";
    expect(summarizePosting(`${COMPANY}\n\n${seeking}`)).toBe(seeking);
    expect(summarizePosting(`Welcome\n\n${COMPANY}`)).toBe(COMPANY);
    expect(summarizePosting("Build things.")).toBe("Build things.");
    expect(summarizePosting("  \n ")).toBeNull();
  });

  it("clips long text at a sentence, or at a word when there is none", () => {
    const sentence = "You will build reliable payment systems for every customer. ";
    const long = summarizePosting(sentence.repeat(20)) ?? "";
    expect(long.length).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
    expect(long.endsWith(".")).toBe(true);
    const words = summarizePosting("payments ".repeat(100)) ?? "";
    expect(words.endsWith("payments…")).toBe(true);
  });
});
