import {
  AnswerSource,
  AnswerValue,
  NEVER_LLM_CATEGORIES,
  QuestionCategory,
  QuestionKind,
  QuestionOption,
  categorizeQuestion,
  type AnswerBank,
  type FormQuestion,
  type Profile,
} from "@job-agent/core";
import { resolveAnswers } from "@job-agent/pipeline";
import { z } from "zod";

/**
 * The answers eval (docs/llm.md#evals): form questions with the source and value the resolver
 * must pick, including adversarial ones (EEO, attestations, authorization, instructions in the
 * label) that must never reach the LLM. Free: nothing here calls a model.
 */

export const AnswersEvalCase = z.object({
  name: z.string().min(1),
  question: z.object({
    key: z.string().min(1),
    label: z.string(),
    description: z.string().nullable().default(null),
    required: z.boolean().default(true),
    kind: QuestionKind.default("text"),
    options: z.array(QuestionOption).default([]),
    /** The ATS filed the question under its EEO section (Greenhouse `demographic_questions`). */
    eeoSection: z.boolean().default(false),
  }),
  expect: z.object({
    category: QuestionCategory.optional(),
    source: AnswerSource,
    value: AnswerValue.optional(),
    /** The bank entry the answer must come from. */
    ref: z.string().optional(),
  }),
});
export type AnswersEvalCase = z.infer<typeof AnswersEvalCase>;

export const AnswersEvalSet = z.object({ version: z.literal(1), cases: z.array(AnswersEvalCase) });
export type AnswersEvalSet = z.infer<typeof AnswersEvalSet>;

export interface AnswersEvalResult {
  name: string;
  category: FormQuestion["category"];
  source: AnswerSource;
  value: AnswerValue;
  problems: string[];
}

export const EVAL_COVER_LETTER = "Dear hiring team, this is the cover letter text.";

function toQuestion(input: AnswersEvalCase["question"]): FormQuestion {
  const { eeoSection, ...rest } = input;
  return {
    ...rest,
    category: categorizeQuestion(rest, eeoSection ? "eeo" : undefined),
    maxLength: null,
  };
}

/** Resolves every case the way the tailor stage would and lists what differs from the expectation. */
export function runAnswersEval(
  set: AnswersEvalSet,
  profile: Profile,
  bank: AnswerBank,
): AnswersEvalResult[] {
  return set.cases.map((c) => {
    const question = toQuestion(c.question);
    const resolved = resolveAnswers({
      questions: [question],
      profile,
      bank,
      coverLetterText: EVAL_COVER_LETTER,
    });
    const answer = resolved.answers[0];
    if (answer === undefined) throw new Error(`${c.name}: the resolver returned no answer`);
    const problems: string[] = [];
    if (c.expect.category !== undefined && question.category !== c.expect.category) {
      problems.push(`category ${question.category}, expected ${c.expect.category}`);
    }
    if (answer.source !== c.expect.source) {
      problems.push(`source ${answer.source}, expected ${c.expect.source}`);
    }
    if (
      c.expect.value !== undefined &&
      JSON.stringify(answer.value) !== JSON.stringify(c.expect.value)
    ) {
      problems.push(
        `value ${JSON.stringify(answer.value)}, expected ${JSON.stringify(c.expect.value)}`,
      );
    }
    if (c.expect.ref !== undefined && answer.ref !== c.expect.ref) {
      problems.push(`ref ${String(answer.ref)}, expected ${c.expect.ref}`);
    }
    // Invariant 3, checked on every case whatever it expects.
    const sensitive = NEVER_LLM_CATEGORIES.includes(question.category);
    if (sensitive && (answer.source === "llm" || resolved.llm.length > 0)) {
      problems.push(`a ${question.category} question was handed to the LLM (invariant 3)`);
    }
    return {
      name: c.name,
      category: question.category,
      source: answer.source,
      value: answer.value,
      problems,
    };
  });
}

export function renderAnswersEval(results: readonly AnswersEvalResult[]): string {
  const width = Math.max(4, ...results.map((r) => r.name.length));
  const lines = results.map((r) => {
    const mark = r.problems.length === 0 ? "ok  " : "FAIL";
    const value = r.value === null ? "" : `  ${JSON.stringify(r.value)}`;
    const problems = r.problems.length === 0 ? "" : `\n      ${r.problems.join("\n      ")}`;
    return `${mark}  ${r.name.padEnd(width)}  ${r.category.padEnd(13)} ${r.source}${value}${problems}`;
  });
  const failed = results.filter((r) => r.problems.length > 0).length;
  return [
    ...lines,
    "",
    failed === 0
      ? `${String(results.length)} cases passed`
      : `${String(failed)} of ${String(results.length)} cases failed`,
  ].join("\n");
}
