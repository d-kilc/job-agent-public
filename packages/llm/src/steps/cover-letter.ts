import {
  CoverLetter,
  formatIssues,
  profileSources,
  punctuationProblem,
  type FitScore,
  type Job,
  type LlmStepResult,
  type Profile,
} from "@job-agent/core";
import { resolveStepConfig, type StepConfig } from "../config.ts";
import { buildProfileDigest } from "../profile-digest.ts";
import {
  COVER_LETTER_PROMPT_VERSION,
  CoverLetterOutput,
  buildCoverLetterPrompt,
} from "../prompts/cover-letter.ts";
import type { StructuredCaller } from "../structured.ts";
import { capIssues, runStep, type Validated } from "./run.ts";

export interface CoverLetterDeps {
  call: StructuredCaller;
  now: () => Date;
  config?: Partial<StepConfig>;
}

export interface CoverLetterInput {
  profile: Profile;
  job: Job;
  fit: FitScore | null;
  feedback?: readonly string[];
  profileText?: string;
}

/**
 * Banned punctuation asks for a rewrite but doesn't fail the last attempt: the pipeline's
 * `banned_punctuation` check catches what's left and keeps the draft for you to see.
 */
export function validateCoverLetterOutput(
  parsed: unknown,
  profile: Profile,
  attempt = { last: false },
): Validated<CoverLetter> {
  if (parsed === null) return { ok: false, issues: ["output was not JSON matching the schema"] };
  const result = CoverLetter.safeParse(parsed);
  if (!result.success) return { ok: false, issues: formatIssues(result.error) };
  const sources = profileSources(profile);
  const issues: string[] = [];
  result.data.paragraphs.forEach((p, i) => {
    p.sourceIds.forEach((id) => {
      if (!sources.has(id)) issues.push(`paragraphs[${String(i)}]: unknown id "${id}"`);
    });
    const problem = attempt.last ? null : punctuationProblem(p.text);
    if (problem !== null) issues.push(`paragraphs[${String(i)}]: ${problem}`);
  });
  return issues.length === 0
    ? { ok: true, value: result.data }
    : { ok: false, issues: capIssues(issues) };
}

/** The cover-letter step (docs/llm.md#cover-letter). Word count and numbers are checked in the pipeline. */
export async function writeCoverLetter(
  deps: CoverLetterDeps,
  input: CoverLetterInput,
): Promise<LlmStepResult<CoverLetter>> {
  const prompt = buildCoverLetterPrompt({
    job: input.job,
    profileText: input.profileText ?? buildProfileDigest(input.profile),
    fit: input.fit,
    feedback: input.feedback ?? [],
  });
  return runStep({
    call: deps.call,
    now: deps.now,
    config: resolveStepConfig("cover-letter", deps.config),
    promptVersion: COVER_LETTER_PROMPT_VERSION,
    system: prompt.system,
    user: prompt.user,
    schema: CoverLetterOutput,
    validate: (parsed, attempt) => validateCoverLetterOutput(parsed, input.profile, attempt),
  });
}
