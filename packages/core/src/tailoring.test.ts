import { describe, expect, it } from "vitest";
import {
  CoverLetter,
  TailoredResume,
  coverLetterFromText,
  coverLetterText,
  fidelityFeedback,
  summarizeFidelity,
  wordCount,
  type FidelityReport,
} from "./tailoring.ts";

describe("TailoredResume", () => {
  it("requires every resume line to cite a source", () => {
    const resume = {
      summary: { text: "Backend engineer.", sourceIds: [] },
      experience: [],
      projects: [],
      skills: [],
      educationIds: [],
      requirementsAddressed: [],
    };
    expect(TailoredResume.safeParse(resume).success).toBe(false);
    expect(
      TailoredResume.safeParse({ ...resume, summary: { ...resume.summary, sourceIds: ["s1"] } })
        .success,
    ).toBe(true);
  });
});

describe("cover letters", () => {
  it("lets a paragraph about the company cite nothing, but needs a paragraph", () => {
    expect(CoverLetter.safeParse({ paragraphs: [{ text: "Hi.", sourceIds: [] }] }).success).toBe(
      true,
    );
    expect(CoverLetter.safeParse({ paragraphs: [] }).success).toBe(false);
  });

  it("round-trips text through paragraphs", () => {
    const letter = coverLetterFromText("First para\nwrapped line.\n\n\nSecond para.\n");
    expect(letter.paragraphs.map((p) => p.text)).toEqual([
      "First para wrapped line.",
      "Second para.",
    ]);
    expect(letter.paragraphs.every((p) => p.sourceIds.length === 0)).toBe(true);
    expect(coverLetterText(letter)).toBe("First para wrapped line.\n\nSecond para.");
  });

  it("counts words", () => {
    expect(wordCount("  one two\nthree  ")).toBe(3);
    expect(wordCount("")).toBe(0);
  });
});

describe("fidelity reports", () => {
  const report: FidelityReport = {
    attempt: 2,
    issues: [
      {
        check: "number_not_in_source",
        document: "resume",
        path: "experience[0].bullets[1]",
        message: "50% is not in the cited sources",
      },
    ],
    judge: {
      model: "claude-opus-5-5",
      lines: [
        { document: "resume", path: "summary", verdict: "supported", reason: "ok" },
        { document: "cover_letter", path: "paragraphs[1]", verdict: "exaggerated", reason: "led" },
        { document: "answers", path: "answers.question_1", verdict: "unsupported", reason: "new" },
      ],
    },
    passed: false,
  };

  it("summarises counts for the revision item", () => {
    expect(summarizeFidelity(report)).toEqual({
      passed: false,
      attempt: 2,
      issueCount: 1,
      exaggerated: 1,
      unsupported: 1,
    });
  });

  it("turns the violations into feedback lines, leaving supported lines out", () => {
    expect(fidelityFeedback(report)).toEqual([
      "resume experience[0].bullets[1]: 50% is not in the cited sources",
      "cover_letter paragraphs[1]: exaggerated: led",
      "answers answers.question_1: unsupported: new",
    ]);
  });
});
