import { describe, expect, it } from "vitest";
import { makeJob } from "../__fixtures__/job.ts";
import { RUNNER_QUESTIONS, runnerRevision } from "../__fixtures__/runner.ts";
import { buildFillPlan } from "./plan.ts";

describe("buildFillPlan", () => {
  it("turns every answered question into a field action and drops the unanswered ones", () => {
    const plan = buildFillPlan(runnerRevision(makeJob(), 1), RUNNER_QUESTIONS);
    expect(plan).toEqual([
      {
        fieldKey: "first_name",
        label: "First Name",
        kind: "text",
        required: true,
        value: "Jordan",
        document: null,
      },
      {
        fieldKey: "resume",
        label: "Resume/CV",
        kind: "file",
        required: true,
        value: "resume",
        document: "resume",
      },
      {
        fieldKey: "question_1",
        label: "Are you willing to relocate?",
        kind: "select",
        required: true,
        value: "no",
        document: null,
      },
    ]);
  });

  it("never plans an open question, a blank, or a file without a document", () => {
    const revision = runnerRevision(makeJob(), 1, {
      answers: [
        { key: "question_1", value: null, source: "open", sourceIds: [], ref: "q-1" },
        { key: "question_2", value: "", source: "blank", sourceIds: [], ref: null },
        { key: "resume", value: "resume.pdf", source: "user", sourceIds: [], ref: null },
        { key: "cover_letter_text", value: "Dear Acme", source: "llm", sourceIds: [], ref: null },
      ],
    });
    expect(buildFillPlan(revision, RUNNER_QUESTIONS)).toEqual([
      {
        fieldKey: "cover_letter_text",
        label: "cover_letter_text",
        kind: "text",
        required: false,
        value: "Dear Acme",
        document: null,
      },
    ]);
  });

  it("keeps multiselect values as a list", () => {
    const revision = runnerRevision(makeJob(), 1, {
      answers: [{ key: "question_3", value: ["a", "b"], source: "user", sourceIds: [], ref: null }],
    });
    const base = RUNNER_QUESTIONS[2];
    if (base === undefined) throw new Error("fixture");
    const questions = [
      {
        ...base,
        key: "question_3",
        kind: "multiselect" as const,
        options: [
          { label: "A", value: "a" },
          { label: "B", value: "b" },
        ],
      },
    ];
    expect(buildFillPlan(revision, questions)[0]).toMatchObject({
      kind: "multiselect",
      value: ["a", "b"],
    });
  });
});
