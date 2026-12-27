import {
  NEVER_LLM_CATEGORIES,
  profileSources,
  punctuationProblem,
  type FormQuestion,
  type Job,
  type LlmStepResult,
  type Profile,
  type SourcedText,
} from "@job-agent/core";
import { resolveStepConfig, type StepConfig } from "../config.ts";
import { buildProfileDigest } from "../profile-digest.ts";
import {
  ANSWERS_PROMPT_VERSION,
  AnswersOutput,
  DEFAULT_ANSWER_MAX_CHARS,
  buildAnswersPrompt,
  type AnswersOutput as AnswersOutputType,
} from "../prompts/answers.ts";
import type { StructuredCaller } from "../structured.ts";
import { capIssues, runStep, type Validated } from "./run.ts";

export interface DraftAnswersDeps {
  call: StructuredCaller;
  now: () => Date;
  config?: Partial<StepConfig>;
}

export interface DraftAnswersInput {
  profile: Profile;
  job: Job;
  /** Free-text questions only; sensitive categories are refused here as a last line of defence. */
  questions: readonly FormQuestion[];
  feedback?: readonly string[];
  profileText?: string;
}

/** Drafted answers keyed by question key. A question the model left empty is absent. */
export type DraftedAnswers = Record<string, SourcedText>;

export class SensitiveQuestionError extends Error {
  readonly keys: string[];
  constructor(keys: string[]) {
    super(`refusing to draft sensitive questions: ${keys.join(", ")}`);
    this.name = "SensitiveQuestionError";
    this.keys = keys;
  }
}

/** Banned punctuation is handled as in `validateCoverLetterOutput`. */
export function validateAnswersOutput(
  parsed: AnswersOutputType | null,
  questions: readonly FormQuestion[],
  profile: Profile,
  attempt = { last: false },
): Validated<DraftedAnswers> {
  if (parsed === null) return { ok: false, issues: ["output was not JSON matching the schema"] };
  const sources = profileSources(profile);
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const issues: string[] = [];
  const drafted: DraftedAnswers = {};
  // An empty text means the profile can't answer it truthfully: the question is left to you.
  const declined = new Set<string>();
  for (const answer of parsed.answers) {
    const question = byKey.get(answer.key);
    if (question === undefined) {
      issues.push(`answers: "${answer.key}" is not one of the questions`);
      continue;
    }
    const text = answer.text.trim();
    if (text === "") {
      declined.add(answer.key);
      continue;
    }
    const limit = question.maxLength ?? DEFAULT_ANSWER_MAX_CHARS;
    if (text.length > limit) {
      issues.push(`${answer.key}: ${String(text.length)} characters, limit ${String(limit)}`);
    }
    for (const id of answer.sourceIds) {
      if (!sources.has(id)) issues.push(`${answer.key}: unknown id "${id}"`);
    }
    const problem = attempt.last ? null : punctuationProblem(text);
    if (problem !== null) issues.push(`${answer.key}: ${problem}`);
    drafted[answer.key] = { text, sourceIds: answer.sourceIds };
  }
  for (const q of questions) {
    if (
      !(q.key in drafted) &&
      !declined.has(q.key) &&
      !issues.some((i) => i.startsWith(`${q.key}:`))
    ) {
      issues.push(`${q.key}: no answer given`);
    }
  }
  return issues.length === 0
    ? { ok: true, value: drafted }
    : { ok: false, issues: capIssues(issues) };
}

/**
 * The answer-questions step (docs/llm.md#answer-questions, rule 5): drafts the open-ended
 * free-text questions only. Throws before any call if a sensitive question slips through
 * (invariant 3: EEO, attestations, authorization and sponsorship never reach the model).
 */
export async function draftAnswers(
  deps: DraftAnswersDeps,
  input: DraftAnswersInput,
): Promise<LlmStepResult<DraftedAnswers>> {
  const sensitive = input.questions
    .filter((q) => (NEVER_LLM_CATEGORIES as readonly string[]).includes(q.category))
    .map((q) => q.key);
  if (sensitive.length > 0) throw new SensitiveQuestionError(sensitive);

  const prompt = buildAnswersPrompt({
    job: input.job,
    profileText: input.profileText ?? buildProfileDigest(input.profile),
    questions: input.questions,
    feedback: input.feedback ?? [],
  });
  return runStep({
    call: deps.call,
    now: deps.now,
    config: resolveStepConfig("answer-questions", deps.config),
    promptVersion: ANSWERS_PROMPT_VERSION,
    system: prompt.system,
    user: prompt.user,
    schema: AnswersOutput,
    validate: (parsed, attempt) =>
      validateAnswersOutput(parsed, input.questions, input.profile, attempt),
  });
}
