import { describe, expect, it } from "vitest";
import { makeJob, makePreferences } from "../__fixtures__/job.ts";
import { findNoSponsorshipPhrase, sponsorship } from "./sponsorship.ts";

const needs = makePreferences({
  workAuthorization: { authorizedCountries: ["US"], requiresSponsorship: true },
});
const doesNotNeed = makePreferences();

describe("findNoSponsorshipPhrase", () => {
  it.each([
    "We are unable to sponsor visas for this role.",
    "Acme cannot provide visa sponsorship at this time.",
    "This position is not eligible for visa sponsorship.",
    "Candidates must be authorized to work in the US without sponsorship.",
    "No visa sponsorship is available.",
    "Sponsorship is not available for this position.",
    "We will not sponsor applicants for work visas.",
  ])("finds a clear statement: %s", (text) => {
    expect(findNoSponsorshipPhrase(text)).toBeDefined();
  });

  it.each([
    "We offer visa sponsorship for exceptional candidates.",
    "Are you now or will you in the future require sponsorship?",
    "Sponsorship available.",
    "We sponsor H-1B transfers.",
  ])("ignores mentions that don't rule sponsorship out: %s", (text) => {
    expect(findNoSponsorshipPhrase(text)).toBeUndefined();
  });
});

describe("sponsorship", () => {
  it("rejects a posting that rules out sponsorship when you need it", () => {
    const job = makeJob({ descriptionText: "Great team.\nWe are unable to sponsor visas." });
    const result = sponsorship(job, needs);
    expect(result.passed).toBe(false);
    expect(result.reason).toBe('posting says "unable to sponsor visas"');
  });

  it("passes when sponsorship isn't mentioned or is merely asked about (unknown passes)", () => {
    expect(sponsorship(makeJob({ descriptionText: "Great team." }), needs).passed).toBe(true);
    expect(
      sponsorship(makeJob({ descriptionText: "Will you require sponsorship?" }), needs).passed,
    ).toBe(true);
  });

  it("never applies when you don't need sponsorship", () => {
    const job = makeJob({ descriptionText: "We are unable to sponsor visas." });
    expect(sponsorship(job, doesNotNeed).passed).toBe(true);
  });
});
