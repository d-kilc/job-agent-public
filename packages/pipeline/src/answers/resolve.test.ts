import type { AnswerBank, FormQuestion } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { exampleAnswers, exampleProfile } from "../__fixtures__/profile.ts";
import {
  applyBankAnswer,
  bankMatches,
  profileValueFor,
  resolveAnswers,
  validateAnswerValue,
} from "./resolve.ts";

const profile = exampleProfile();
const bank = exampleAnswers();

function q(overrides: Partial<FormQuestion> & Pick<FormQuestion, "key" | "label">): FormQuestion {
  return {
    description: null,
    required: true,
    kind: "text",
    options: [],
    category: "custom",
    maxLength: null,
    ...overrides,
  };
}
const yesNo = [
  { label: "Yes", value: "1" },
  { label: "No", value: "0" },
];

function resolve(
  questions: FormQuestion[],
  options: { bank?: AnswerBank; coverLetterText?: string | null } = {},
) {
  return resolveAnswers({
    questions,
    profile,
    bank: options.bank ?? bank,
    coverLetterText: options.coverLetterText ?? null,
  });
}

describe("standard fields", () => {
  it("maps names, contact details, links and the current company from the profile", () => {
    const questions = [
      q({ key: "first_name", label: "First Name", category: "standard" }),
      q({ key: "last_name", label: "Last Name", category: "standard" }),
      q({ key: "email", label: "Email", category: "standard" }),
      q({ key: "phone", label: "Phone", category: "standard", required: false }),
      q({ key: "location", label: "Location (City)", kind: "location", category: "standard" }),
      q({ key: "question_1", label: "LinkedIn Profile" }),
      q({ key: "question_2", label: "GitHub" }),
      q({ key: "question_3", label: "Current company" }),
    ];
    const { answers, open, llm } = resolve(questions);
    expect(open).toEqual([]);
    expect(llm).toEqual([]);
    expect(answers.map((a) => [a.key, a.value, a.source])).toEqual([
      ["first_name", "Alex", "profile"],
      ["last_name", "Example", "profile"],
      ["email", "alex@example.com", "profile"],
      ["phone", "+1 555 0100", "profile"],
      ["location", "Denver, CO", "profile"],
      ["question_1", "https://www.linkedin.com/in/alex-example", "profile"],
      ["question_2", "https://github.com/alex-example", "profile"],
      ["question_3", "Acme Payments", "profile"],
    ]);
  });

  it("answers preferred and legal name variants from the profile, never the LLM", () => {
    const { answers, llm } = resolve([
      q({ key: "question_1", label: "Preferred First Name", kind: "text" }),
      q({ key: "question_2", label: "Legal last name", kind: "text" }),
      q({ key: "question_3", label: "Preferred name", kind: "text" }),
      q({ key: "question_4", label: "Full legal name", kind: "text" }),
    ]);
    expect(llm).toEqual([]);
    expect(answers.map((a) => [a.key, a.value, a.source])).toEqual([
      ["question_1", "Alex", "profile"],
      ["question_2", "Example", "profile"],
      ["question_3", "Alex", "profile"],
      ["question_4", "Alex Example", "profile"],
    ]);
  });

  it("opens a required standard field the profile can't fill and leaves an optional one blank", () => {
    const bare = { ...profile, basics: { ...profile.basics, phone: undefined, links: [] } };
    const { answers, open } = resolveAnswers({
      questions: [
        q({ key: "phone", label: "Phone", category: "standard", required: true }),
        q({ key: "question_1", label: "LinkedIn Profile", required: false }),
      ],
      profile: bare,
      bank,
      coverLetterText: null,
    });
    expect(open.map((o) => o.key)).toEqual(["phone"]);
    expect(answers.map((a) => a.source)).toEqual(["open", "blank"]);
    expect(
      profileValueFor(q({ key: "website", label: "Website", category: "standard" }), bare),
    ).toBeNull();
  });
});

describe("documents", () => {
  it("points file fields at the rendered documents and fills a cover letter textarea with the text", () => {
    const questions = [
      q({ key: "resume", label: "Resume/CV", kind: "file", category: "resume" }),
      q({
        key: "cover_letter",
        label: "Cover Letter",
        kind: "file",
        category: "cover_letter",
        required: false,
      }),
      q({
        key: "question_9",
        label: "Paste your cover letter",
        kind: "textarea",
        category: "cover_letter",
      }),
    ];
    const { answers } = resolve(questions, { coverLetterText: "Dear team,\n\nHello." });
    expect(answers.map((a) => [a.value, a.source])).toEqual([
      ["resume", "document"],
      ["cover_letter", "document"],
      ["Dear team,\n\nHello.", "document"],
    ]);
  });

  it("opens a required cover letter field when no letter was written", () => {
    const { open, answers } = resolve([
      q({ key: "cover_letter", label: "Cover Letter", kind: "file", category: "cover_letter" }),
      q({
        key: "cover_letter_2",
        label: "Cover Letter",
        kind: "file",
        category: "cover_letter",
        required: false,
      }),
    ]);
    expect(open.map((o) => o.key)).toEqual(["cover_letter"]);
    expect(answers[1]?.source).toBe("blank");
  });
});

describe("EEO (never the LLM)", () => {
  const gender = q({
    key: "gender",
    label: "Gender",
    kind: "select",
    required: false,
    category: "eeo",
    options: [
      { label: "Male", value: "1" },
      { label: "Female", value: "2" },
      { label: "Decline To Self Identify", value: "3" },
    ],
  });
  const veteran = q({
    key: "veteran_status",
    label: "Veteran Status",
    kind: "select",
    required: false,
    category: "eeo",
    options: [
      { label: "I am not a protected veteran", value: "1" },
      { label: "I don't wish to answer", value: "3" },
    ],
  });

  it("picks the decline option by default, however it is worded", () => {
    const { answers, llm } = resolve([gender, veteran]);
    expect(llm).toEqual([]);
    expect(answers).toEqual([
      expect.objectContaining({ key: "gender", value: "3", source: "eeo" }),
      expect.objectContaining({ key: "veteran_status", value: "3", source: "eeo" }),
    ]);
  });

  it("uses a disclosed value when it matches an option exactly", () => {
    const disclosing: AnswerBank = {
      ...bank,
      eeo: { ...bank.eeo, veteran: "I am not a protected veteran" },
    };
    const { answers } = resolve([veteran], { bank: disclosing });
    expect(answers[0]).toMatchObject({ value: "1", source: "eeo" });
  });

  it("leaves an optional EEO question blank and opens a required one when no option fits", () => {
    const noDecline = { ...gender, options: gender.options.slice(0, 2) };
    expect(resolve([noDecline]).answers[0]?.source).toBe("blank");
    const required = { ...noDecline, required: true };
    const { open, answers } = resolve([required]);
    expect(open).toEqual([required]);
    expect(answers[0]).toMatchObject({ source: "open", value: null });
  });

  it("never hands an EEO question to the LLM even when it is free text", () => {
    const text = q({
      key: "question_8",
      label: "Please share your pronouns",
      kind: "textarea",
      required: true,
      category: "eeo",
    });
    const { llm, open } = resolve([text]);
    expect(llm).toEqual([]);
    expect(open).toEqual([text]);
  });
});

describe("authorization and attestations (bank only)", () => {
  const authorized = q({
    key: "question_2",
    label: "Are you legally authorized to work in the United States?",
    kind: "select",
    options: yesNo,
    category: "authorization",
  });
  const sponsorship = q({
    key: "question_3",
    label: "Will you now or in the future require sponsorship for employment visa status?",
    kind: "select",
    options: yesNo,
    category: "authorization",
  });
  const attest = q({
    key: "question_7",
    label: "I certify that the information provided is true and complete.",
    kind: "checkbox",
    category: "attestation",
  });

  it("answers from the bank with the option's value and the entry's id", () => {
    const { answers, llm } = resolve([authorized, sponsorship]);
    expect(llm).toEqual([]);
    expect(answers).toEqual([
      expect.objectContaining({ value: "1", source: "bank", ref: "work-authorization" }),
      expect.objectContaining({ value: "0", source: "bank", ref: "sponsorship" }),
    ]);
  });

  it("opens the question when the bank has nothing, even for free text", () => {
    const { open, llm, answers } = resolve([attest]);
    expect(llm).toEqual([]);
    expect(open).toEqual([attest]);
    expect(answers[0]?.source).toBe("open");
    const textual = q({
      key: "question_9",
      label: "Explain your visa situation",
      kind: "textarea",
      category: "authorization",
    });
    expect(resolve([textual]).llm).toEqual([]);
  });

  it("opens the question when the bank answer isn't one of the options", () => {
    const odd = {
      ...authorized,
      options: [
        { label: "I am authorized", value: "a" },
        { label: "I am not", value: "b" },
      ],
    };
    expect(resolve([odd]).open).toEqual([odd]);
  });

  it("opens the question when two bank entries disagree", () => {
    const conflicting: AnswerBank = {
      ...bank,
      answers: [
        ...bank.answers,
        { id: "visa-other", match: ["visa"], answer: "Yes", kind: "choice" },
      ],
    };
    expect(resolve([sponsorship], { bank: conflicting }).open).toEqual([sponsorship]);
  });
});

describe("custom questions", () => {
  it("prefers the bank, then the LLM for free text, and opens anything else", () => {
    const heard = q({ key: "question_5", label: "How did you hear about this job?" });
    const why = q({
      key: "question_4",
      label: "Why do you want to work at Acme?",
      kind: "textarea",
    });
    const years = q({ key: "question_6", label: "Years of experience with Go", kind: "number" });
    const optionalSelect = q({
      key: "question_7",
      label: "T-shirt size",
      kind: "select",
      required: false,
      options: [{ label: "M", value: "m" }],
    });
    const { answers, open, llm } = resolve([heard, why, years, optionalSelect]);
    expect(answers.map((a) => [a.key, a.source])).toEqual([
      ["question_5", "bank"],
      ["question_4", "llm"],
      ["question_6", "open"],
      ["question_7", "blank"],
    ]);
    expect(answers[0]?.value).toBe("Company careers page");
    expect(open).toEqual([years]);
    expect(llm).toEqual([why]);
  });

  it("applies bank answers to multiselects by splitting on commas", () => {
    const languages = q({
      key: "question_5",
      label: "Which languages have you used in production?",
      kind: "multiselect",
      options: [
        { label: "TypeScript", value: "10" },
        { label: "Go", value: "11" },
        { label: "Rust", value: "12" },
      ],
    });
    const entry = {
      id: "langs",
      match: ["languages have you used"],
      answer: "TypeScript, Go",
      kind: "choice" as const,
    };
    expect(applyBankAnswer(languages, entry)).toEqual(["10", "11"]);
    expect(applyBankAnswer(languages, { ...entry, answer: "TypeScript, Elixir" })).toBeNull();
    expect(bankMatches(languages, { ...bank, answers: [entry] })).toEqual([entry]);
  });
});

describe("validateAnswerValue", () => {
  it("accepts only real options, numbers and in-limit text", () => {
    const select = q({ key: "s", label: "S", kind: "select", options: yesNo });
    expect(validateAnswerValue(select, "1")).toBeNull();
    expect(validateAnswerValue(select, "maybe")).toMatch(/options/);
    expect(validateAnswerValue(q({ key: "n", label: "N", kind: "number" }), "4")).toBeNull();
    expect(validateAnswerValue(q({ key: "n", label: "N", kind: "number" }), "four")).toMatch(
      /number/,
    );
    expect(validateAnswerValue(q({ key: "t", label: "T", maxLength: 3 }), "abcd")).toMatch(
      /at most 3/,
    );
    expect(validateAnswerValue(q({ key: "t", label: "T", required: false }), null)).toBeNull();
    expect(validateAnswerValue(q({ key: "t", label: "T" }), null)).toMatch(/required/);
    expect(validateAnswerValue(q({ key: "f", label: "F", kind: "file" }), "x")).toMatch(
      /documents/,
    );
  });
});
