import type { FormQuestion } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { fakeCaller, now, reply } from "../__fixtures__/caller.ts";
import { exampleJob, exampleProfile } from "../__fixtures__/example.ts";
import { ANSWERS_PROMPT_VERSION } from "../prompts/answers.ts";
import { SensitiveQuestionError, draftAnswers, validateAnswersOutput } from "./answers.ts";

const profile = exampleProfile();

function question(overrides: Partial<FormQuestion> = {}): FormQuestion {
  return {
    key: "question_1",
    label: "Why Acme?",
    description: null,
    required: true,
    kind: "textarea",
    options: [],
    category: "custom",
    maxLength: null,
    ...overrides,
  };
}

const questions = [
  question(),
  question({ key: "question_2", label: "Describe a hard bug.", maxLength: 50 }),
];

describe("draftAnswers", () => {
  it("drafts every free-text question with sources", async () => {
    const answers = {
      answers: [
        { key: "question_1", text: "The ledger work.", sourceIds: ["acme-ledger-rewrite"] },
        { key: "question_2", text: "A race in CI.", sourceIds: ["initech-ci"] },
      ],
    };
    const { call, requests } = fakeCaller([reply(answers)]);
    const result = await draftAnswers({ call, now }, { profile, job: exampleJob(), questions });
    expect(result.output).toEqual({
      question_1: { text: "The ledger work.", sourceIds: ["acme-ledger-rewrite"] },
      question_2: { text: "A race in CI.", sourceIds: ["initech-ci"] },
    });
    expect(result.promptVersion).toBe(ANSWERS_PROMPT_VERSION);
    expect(requests[0]?.effort).toBe("medium");
    expect(requests[0]?.messages[0]?.content).toContain(
      '<form_question key="question_2" max_chars="50">',
    );
  });

  it("never sends EEO, attestation or authorization questions to the model", async () => {
    const { call, requests } = fakeCaller([]);
    for (const category of ["eeo", "attestation", "authorization"] as const) {
      await expect(
        draftAnswers(
          { call, now },
          { profile, job: exampleJob(), questions: [question({ key: "q", category })] },
        ),
      ).rejects.toBeInstanceOf(SensitiveQuestionError);
    }
    expect(requests).toHaveLength(0);
  });

  it("flags missing, extra, too long and unsourced answers", () => {
    const result = validateAnswersOutput(
      {
        answers: [
          { key: "question_2", text: "x".repeat(51), sourceIds: ["nope"] },
          { key: "question_9", text: "extra", sourceIds: [] },
        ],
      },
      questions,
      profile,
    );
    expect(result).toEqual({
      ok: false,
      issues: [
        "question_2: 51 characters, limit 50",
        'question_2: unknown id "nope"',
        'answers: "question_9" is not one of the questions',
        "question_1: no answer given",
      ],
    });
  });

  it("flags colons and em dashes until the last attempt", () => {
    const output = {
      answers: [
        { key: "question_1", text: "Two reasons: speed \u2014 and care.", sourceIds: [] },
        { key: "question_2", text: "Short.", sourceIds: [] },
      ],
    };
    const first = validateAnswersOutput(output, questions, profile);
    expect(first.ok ? [] : first.issues).toEqual([
      expect.stringContaining("question_1: uses a colon and an em dash"),
    ]);
    expect(validateAnswersOutput(output, questions, profile, { last: true }).ok).toBe(true);
  });

  it("accepts an empty answer as declined and leaves it out of the drafts", () => {
    const result = validateAnswersOutput(
      {
        answers: [
          { key: "question_1", text: "   ", sourceIds: [] },
          { key: "question_2", text: "Short.", sourceIds: [] },
        ],
      },
      questions,
      profile,
    );
    expect(result).toEqual({ ok: true, value: { question_2: { text: "Short.", sourceIds: [] } } });
  });
});
