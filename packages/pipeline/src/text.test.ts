import { describe, expect, it } from "vitest";
import { containsPhrase, findPhrase, foldText, normalizeTitle } from "./text.ts";

describe("foldText", () => {
  it("lowercases and folds hyphens, slashes and punctuation to single spaces", () => {
    expect(foldText("Full-Stack  Engineer (Remote) / Platform")).toBe(
      "full stack engineer remote platform",
    );
    expect(foldText("Front‑End Engineer")).toBe("front end engineer"); // U+2011 non-breaking hyphen
  });
});

describe("containsPhrase", () => {
  it("matches whole words only", () => {
    expect(containsPhrase("Senior Software Engineer", "software engineer")).toBe(true);
    expect(containsPhrase("Software Engineering Manager", "software engineer")).toBe(false);
    expect(containsPhrase("Internal Tools Lead", "intern")).toBe(false);
    expect(containsPhrase("Software Engineer Intern", "intern")).toBe(true);
  });

  it("is insensitive to case, hyphens and extra spaces", () => {
    expect(containsPhrase("FULL-STACK ENGINEER", "full stack engineer")).toBe(true);
    expect(containsPhrase("Full Stack Engineer", "full-stack engineer")).toBe(true);
    expect(containsPhrase("Fullstack Engineer", "full stack engineer")).toBe(false);
  });

  it("ignores question marks and other sentence punctuation", () => {
    expect(
      containsPhrase(
        "Are you authorized to work in the United States?",
        "authorized to work in the united states",
      ),
    ).toBe(true);
    expect(containsPhrase('Do you require "visa" sponsorship!', "visa")).toBe(true);
  });

  it("tolerates a plural only when asked", () => {
    expect(containsPhrase("What are your salary expectations?", "salary expectation")).toBe(false);
    expect(
      containsPhrase("What are your salary expectations?", "salary expectation", {
        allowPlural: true,
      }),
    ).toBe(true);
    expect(containsPhrase("Which branches?", "branch", { allowPlural: true })).toBe(true);
    expect(containsPhrase("Internship", "intern", { allowPlural: true })).toBe(false);
  });

  it("never matches an empty phrase", () => {
    expect(containsPhrase("anything", "")).toBe(false);
    expect(findPhrase("anything", ["", "thing"])).toBeUndefined();
  });
});

describe("normalizeTitle", () => {
  it("drops workplace noise but keeps seniority", () => {
    expect(normalizeTitle("Senior Software Engineer (Remote)")).toBe("senior software engineer");
    expect(normalizeTitle("Senior Software Engineer - Hybrid, US")).toBe(
      "senior software engineer",
    );
    expect(normalizeTitle("Software Engineer")).not.toBe(
      normalizeTitle("Senior Software Engineer"),
    );
  });
});
