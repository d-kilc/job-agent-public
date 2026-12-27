import { z } from "zod";
import {
  QuestionCategory,
  QuestionKind,
  QuestionOption,
  normalizeLabel,
  type FormQuestion,
} from "./form.ts";
import { stableHash } from "./hash.ts";
import { JobId } from "./job.ts";
import { IsoDateTime } from "./primitives.ts";
import { Answer } from "./profile.ts";

/**
 * Where an answer came from (docs/llm.md#answer-questions). The first source that applies wins
 * and is recorded, so review shows provenance and the auto-approval policy can refuse LLM drafts.
 */
export const AnswerSource = z.enum([
  /** Standard fields mapped from `profile.basics` by code. */
  "profile",
  /** The rendered resume or cover letter PDF for a file field. */
  "document",
  /** `answers.eeo`. */
  "eeo",
  /** A matching entry of `answers.answers`. */
  "bank",
  /** Drafted by the answer-questions step; free text only. */
  "llm",
  /** Edited by you in review. */
  "user",
  /** No safe source: an `OpenQuestion` was created and the value stays null until you answer. */
  "open",
  /** Optional question with no source and no safe default: left blank on purpose. */
  "blank",
]);
export type AnswerSource = z.infer<typeof AnswerSource>;

/** Text or a single option value; several option values for a multiselect; null when unanswered. */
export const AnswerValue = z.union([z.string(), z.array(z.string()), z.null()]);
export type AnswerValue = z.infer<typeof AnswerValue>;

export const ProposedAnswer = z.object({
  /** `FormQuestion.key`. */
  key: z.string().min(1),
  value: AnswerValue,
  source: AnswerSource,
  /** Profile ids an LLM draft cites (invariant 1); empty for every other source. */
  sourceIds: z.array(z.string()),
  /** The bank entry (`Answer.id`) or the open question (`OpenQuestion.id`) behind the answer. */
  ref: z.string().nullable(),
});
export type ProposedAnswer = z.infer<typeof ProposedAnswer>;

// ---- Open questions ------------------------------------------------------------------------

export const OpenQuestionStatus = z.enum(["open", "answered"]);
export type OpenQuestionStatus = z.infer<typeof OpenQuestionStatus>;

/**
 * A form question the bank can't answer and an LLM must not draft. Keyed by a hash of the
 * normalised label, kind and options, so the same question on another form is asked once.
 */
export const OpenQuestion = z.object({
  id: z.string().min(1),
  label: z.string(),
  description: z.string().nullable(),
  kind: QuestionKind,
  options: z.array(QuestionOption),
  category: QuestionCategory,
  required: z.boolean(),
  status: OpenQuestionStatus,
  /** Jobs whose applications wait on this question (`needs input` in review). */
  jobIds: z.array(JobId),
  /** The posting that first asked, for context when answering. */
  firstJobId: JobId,
  createdAt: IsoDateTime,
  answeredAt: IsoDateTime.nullable(),
  /** The bank entry your answer became. */
  answerId: z.string().nullable(),
});
export type OpenQuestion = z.infer<typeof OpenQuestion>;

/** The same question, however a form names its field, gets the same id. */
export function openQuestionId(question: Pick<FormQuestion, "label" | "kind" | "options">): string {
  return stableHash([
    normalizeLabel(question.label),
    question.kind,
    question.options.map((o) => normalizeLabel(o.label)).sort(),
  ]);
}

/** The answer-bank entry your answer to an open question becomes: matched by its exact label. */
export function answerFromOpenQuestion(
  question: Pick<OpenQuestion, "id" | "label" | "kind">,
  answer: string,
): Answer {
  const kind = question.kind === "select" || question.kind === "multiselect" ? "choice" : "text";
  return Answer.parse({
    id: `q-${question.id}`,
    match: [question.label.trim()],
    answer,
    kind: question.kind === "number" ? "number" : kind,
  });
}
