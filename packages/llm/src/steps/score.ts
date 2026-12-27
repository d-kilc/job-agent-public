import {
  FitScoreOutput,
  formatIssues,
  type FitScore,
  type Job,
  type LlmStepResult,
  type Profile,
  type SearchPreferences,
} from "@job-agent/core";
import { resolveStepConfig, type StepConfig } from "../config.ts";
import { buildPreferencesDigest, buildProfileDigest } from "../profile-digest.ts";
import { SCORE_PROMPT_VERSION, ScoreOutput, buildScorePrompt } from "../prompts/score.ts";
import type { StructuredCaller } from "../structured.ts";
import { runStep } from "./run.ts";

export interface ScoreDeps {
  call: StructuredCaller;
  now: () => Date;
  /** Overrides for the step's model, effort or max tokens (evals use these to compare settings). */
  config?: Partial<StepConfig>;
}

export interface ScoreContext {
  profile: Profile;
  preferences: SearchPreferences;
  /** Precomputed digests (see `createScorer`); built from the profile and preferences when absent. */
  profileDigest?: string;
  preferencesDigest?: string;
}

type Validated = { ok: true; value: FitScoreOutput } | { ok: false; issues: string[] };

/** Validates the parsed answer against the core schema, which also enforces the 0–100 range. */
function validate(parsed: unknown): Validated {
  if (parsed === null) return { ok: false, issues: ["output was not JSON matching the schema"] };
  const result = FitScoreOutput.safeParse(parsed);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, issues: formatIssues(result.error) };
}

/**
 * The score step: one structured-output call, a single "fix your output" retry when the answer
 * fails validation, and the answering model and time recorded on the result. Policy (the
 * deal-breaker cap, the threshold) is applied by `packages/pipeline`, not here.
 */
export async function scoreJob(
  deps: ScoreDeps,
  context: ScoreContext,
  job: Job,
): Promise<LlmStepResult<FitScore>> {
  const config = resolveStepConfig("score", deps.config);
  const prompt = buildScorePrompt({
    job,
    profileDigest: context.profileDigest ?? buildProfileDigest(context.profile),
    preferencesDigest: context.preferencesDigest ?? buildPreferencesDigest(context.preferences),
  });
  const result = await runStep({
    call: deps.call,
    now: deps.now,
    config,
    promptVersion: SCORE_PROMPT_VERSION,
    system: prompt.system,
    user: prompt.user,
    schema: ScoreOutput,
    validate,
  });
  return {
    ...result,
    output: { ...result.output, model: result.model, scoredAt: deps.now().toISOString() },
  };
}

/** A `Scorer` for `packages/pipeline`: digests computed once, then one call per job. */
export function createScorer(
  deps: ScoreDeps,
  context: ScoreContext,
): (job: Job) => Promise<LlmStepResult<FitScore>> {
  const prepared: ScoreContext = {
    ...context,
    profileDigest: context.profileDigest ?? buildProfileDigest(context.profile),
    preferencesDigest: context.preferencesDigest ?? buildPreferencesDigest(context.preferences),
  };
  return (job) => scoreJob(deps, prepared, job);
}
