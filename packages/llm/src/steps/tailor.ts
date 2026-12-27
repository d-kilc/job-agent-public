import {
  TailoredResume,
  formatIssues,
  profileSources,
  type FitScore,
  type Job,
  type LlmStepResult,
  type Profile,
} from "@job-agent/core";
import { resolveStepConfig, type StepConfig } from "../config.ts";
import { buildProfileDigest } from "../profile-digest.ts";
import { TAILOR_PROMPT_VERSION, TailorOutput, buildTailorPrompt } from "../prompts/tailor.ts";
import type { StructuredCaller } from "../structured.ts";
import { capIssues, runStep, type Validated } from "./run.ts";

export interface TailorDeps {
  call: StructuredCaller;
  now: () => Date;
  config?: Partial<StepConfig>;
}

export interface TailorInput {
  profile: Profile;
  job: Job;
  fit: FitScore | null;
  pageLimit: 1 | 2;
  /** Violations from a rejected attempt, or the owner's regeneration notes. */
  feedback?: readonly string[];
  /** Precomputed `buildProfileDigest(profile)`, when the caller runs several steps. */
  profileText?: string;
}

/**
 * Checks what the retry can fix cheaply: the shape, and that every id exists in the profile and
 * sits in the right section. The deeper fidelity checks (numbers, order, skills) run in
 * `packages/pipeline` and feed a regeneration with feedback instead.
 */
export function validateTailorOutput(parsed: unknown, profile: Profile): Validated<TailoredResume> {
  if (parsed === null) return { ok: false, issues: ["output was not JSON matching the schema"] };
  const result = TailoredResume.safeParse(parsed);
  if (!result.success) return { ok: false, issues: formatIssues(result.error) };
  const resume = result.data;
  const sources = profileSources(profile);
  const issues: string[] = [];
  const known = (id: string, where: string) => {
    if (!sources.has(id)) issues.push(`${where}: unknown id "${id}"`);
  };
  resume.summary?.sourceIds.forEach((id) => {
    known(id, "summary.sourceIds");
  });
  resume.experience.forEach((role, i) => {
    const where = `experience[${String(i)}]`;
    if (sources.get(role.experienceId)?.section !== "experience") {
      issues.push(`${where}.experienceId: "${role.experienceId}" is not an experience id`);
    }
    role.bullets.forEach((b, j) => {
      b.sourceIds.forEach((id) => {
        const source = sources.get(id);
        if (source === undefined) issues.push(`${where}.bullets[${String(j)}]: unknown id "${id}"`);
        else if (source.parentId !== role.experienceId) {
          issues.push(
            `${where}.bullets[${String(j)}]: "${id}" is not a bullet of ${role.experienceId}`,
          );
        }
      });
    });
  });
  resume.projects.forEach((project, i) => {
    const where = `projects[${String(i)}]`;
    if (sources.get(project.projectId)?.section !== "project") {
      issues.push(`${where}.projectId: "${project.projectId}" is not a project id`);
    }
    project.bullets.forEach((b, j) => {
      b.sourceIds.forEach((id) => {
        const source = sources.get(id);
        if (source === undefined) issues.push(`${where}.bullets[${String(j)}]: unknown id "${id}"`);
        else if (source.parentId !== project.projectId) {
          issues.push(
            `${where}.bullets[${String(j)}]: "${id}" is not a bullet of ${project.projectId}`,
          );
        }
      });
    });
  });
  resume.educationIds.forEach((id) => {
    if (sources.get(id)?.section !== "education") issues.push(`educationIds: unknown id "${id}"`);
  });
  return issues.length === 0
    ? { ok: true, value: resume }
    : { ok: false, issues: capIssues(issues) };
}

/** The tailor-resume step (docs/llm.md#tailor-resume): picks and rewords by id, never invents. */
export async function tailorResume(
  deps: TailorDeps,
  input: TailorInput,
): Promise<LlmStepResult<TailoredResume>> {
  const prompt = buildTailorPrompt({
    job: input.job,
    profileText: input.profileText ?? buildProfileDigest(input.profile),
    fit: input.fit,
    pageLimit: input.pageLimit,
    feedback: input.feedback ?? [],
  });
  return runStep({
    call: deps.call,
    now: deps.now,
    config: resolveStepConfig("tailor-resume", deps.config),
    promptVersion: TAILOR_PROMPT_VERSION,
    system: prompt.system,
    user: prompt.user,
    schema: TailorOutput,
    validate: (parsed) => validateTailorOutput(parsed, input.profile),
  });
}
