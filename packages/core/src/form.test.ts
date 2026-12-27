import { describe, expect, it } from "vitest";
import {
  NEVER_LLM_CATEGORIES,
  categorizeQuestion,
  formHash,
  normalizeLabel,
  type FormQuestion,
  type QuestionKind,
} from "./form.ts";

function q(key: string, label: string, kind: QuestionKind = "text") {
  return { key, label, kind };
}

describe("normalizeLabel", () => {
  it("lower-cases and folds punctuation and whitespace", () => {
    expect(normalizeLabel("  Are you LEGALLY-authorized (to work)?\n")).toBe(
      "are you legally authorized to work",
    );
  });
});

describe("categorizeQuestion", () => {
  it("maps Greenhouse's standard fields from their keys", () => {
    for (const key of ["first_name", "last_name", "email", "phone", "linkedin_profile"]) {
      expect(categorizeQuestion(q(key, "Anything"))).toBe("standard");
    }
    expect(categorizeQuestion(q("question_1", "City", "location"))).toBe("standard");
  });

  it("recognises resume and cover letter uploads", () => {
    expect(categorizeQuestion(q("resume", "Resume/CV", "file"))).toBe("resume");
    expect(categorizeQuestion(q("cover_letter", "Cover Letter", "file"))).toBe("cover_letter");
    expect(categorizeQuestion(q("question_9", "Paste your cover letter", "textarea"))).toBe(
      "cover_letter",
    );
    // A text question that mentions a CV is not a resume upload.
    expect(categorizeQuestion(q("question_9", "Link to your CV or portfolio"))).toBe("custom");
  });

  it.each([
    "What is your gender?",
    "Race / Ethnicity",
    "Are you Hispanic or Latino?",
    "Veteran Status",
    "Disability Status",
    "Voluntary Self-Identification of Disability",
    "Please share your pronouns",
    "Sexual orientation (optional)",
  ])("files %j under eeo, never the LLM", (label) => {
    expect(categorizeQuestion(q("question_1", label, "select"))).toBe("eeo");
  });

  it("uses the ATS's own EEO section as the stronger signal", () => {
    expect(categorizeQuestion(q("question_7", "Please select one", "select"), "eeo")).toBe("eeo");
  });

  it.each([
    "Are you legally authorized to work in the United States?",
    "Will you now or in the future require sponsorship for employment visa status?",
    "Do you have the right to work in the UK?",
    "Work Authorisation",
    "Are you eligible to work in Canada?",
    "Do you hold an active security clearance?",
    "Are you a U.S. citizen or permanent resident?",
  ])("files %j under authorization", (label) => {
    expect(categorizeQuestion(q("question_2", label, "select"))).toBe("authorization");
  });

  it.each([
    "I certify that the information provided is true and complete.",
    "Do you consent to a background check?",
    "I acknowledge the privacy notice",
    "Have you ever been convicted of a felony?",
    "Are you at least 18 years of age?",
    "Have you previously worked for Acme?",
    "I agree to the terms and conditions",
    "Do you have a non-compete agreement with your current employer?",
  ])("files %j under attestation", (label) => {
    expect(categorizeQuestion(q("question_3", label, "select"))).toBe("attestation");
  });

  it("leaves ordinary custom questions to the bank and the LLM", () => {
    expect(
      categorizeQuestion(q("question_4", "Why do you want to work at Acme?", "textarea")),
    ).toBe("custom");
    expect(categorizeQuestion(q("question_5", "How did you hear about this job?", "select"))).toBe(
      "custom",
    );
    expect(categorizeQuestion(q("question_6", "Years of experience with Go", "number"))).toBe(
      "custom",
    );
  });

  it("keeps the never-LLM set to the three sensitive categories", () => {
    expect([...NEVER_LLM_CATEGORIES].sort()).toEqual(["attestation", "authorization", "eeo"]);
  });
});

describe("formHash", () => {
  const base: FormQuestion = {
    key: "question_1",
    label: "Why Acme?",
    description: null,
    required: true,
    kind: "textarea",
    options: [],
    category: "custom",
    maxLength: null,
  };

  it("ignores description, label punctuation and case", () => {
    const a = formHash([base]);
    const b = formHash([{ ...base, label: "why acme", description: "Tell us." }]);
    expect(a).toBe(b);
  });

  it("changes when a question, its kind, its options or the required flag change", () => {
    const a = formHash([base]);
    expect(formHash([{ ...base, required: false }])).not.toBe(a);
    expect(formHash([{ ...base, kind: "text" }])).not.toBe(a);
    expect(formHash([{ ...base, options: [{ label: "Yes", value: "1" }] }])).not.toBe(a);
    expect(formHash([base, { ...base, key: "question_2" }])).not.toBe(a);
  });
});
