import {
  profileSources,
  type CoverLetter,
  type JudgedLine,
  type LlmStepResult,
  type Profile,
  type SourcedText,
  type TailoredResume,
} from "@job-agent/core";
import { resolveStepConfig, type StepConfig } from "../config.ts";
import {
  JUDGE_PROMPT_VERSION,
  JudgeOutput,
  buildJudgePrompt,
  type JudgeLine,
  type JudgeOutput as JudgeOutputType,
} from "../prompts/judge.ts";
import type { StructuredCaller } from "../structured.ts";
import { capIssues, runStep, type Validated } from "./run.ts";

export interface JudgeDeps {
  call: StructuredCaller;
  now: () => Date;
  config?: Partial<StepConfig>;
}

export interface JudgeInput {
  lines: readonly JudgeLine[];
  postingText: string | null;
}

/** Splits a judge path (`resume:experience[0].bullets[1]`) back into document and path. */
function splitPath(path: string): { document: JudgedLine["document"]; path: string } {
  const colon = path.indexOf(":");
  const head = colon === -1 ? "" : path.slice(0, colon);
  const document: JudgedLine["document"] =
    head === "cover_letter" ? "cover_letter" : head === "answers" ? "answers" : "resume";
  return { document, path: colon === -1 ? path : path.slice(colon + 1) };
}

export function validateJudgeOutput(
  parsed: JudgeOutputType | null,
  lines: readonly JudgeLine[],
): Validated<JudgedLine[]> {
  if (parsed === null) return { ok: false, issues: ["output was not JSON matching the schema"] };
  const expected = new Set(lines.map((l) => l.path));
  const seen = new Set<string>();
  const issues: string[] = [];
  const verdicts: JudgedLine[] = [];
  for (const line of parsed.lines) {
    if (!expected.has(line.path)) {
      issues.push(`"${line.path}" is not one of the given paths`);
      continue;
    }
    if (seen.has(line.path)) continue;
    seen.add(line.path);
    verdicts.push({ ...splitPath(line.path), verdict: line.verdict, reason: line.reason.trim() });
  }
  for (const path of expected) if (!seen.has(path)) issues.push(`no verdict for "${path}"`);
  return issues.length === 0
    ? { ok: true, value: verdicts }
    : { ok: false, issues: capIssues(issues) };
}

/**
 * The fidelity judge (docs/llm.md#verify-fidelity, step 2): a fresh context that sees each
 * generated line with its cited sources and classifies it. The caller decides what a verdict
 * other than `supported` means (one regeneration, then `needs_attention`).
 */
export async function judgeFidelity(
  deps: JudgeDeps,
  input: JudgeInput,
): Promise<LlmStepResult<JudgedLine[]>> {
  const prompt = buildJudgePrompt(input);
  return runStep({
    call: deps.call,
    now: deps.now,
    config: resolveStepConfig("verify-fidelity", deps.config),
    promptVersion: JUDGE_PROMPT_VERSION,
    system: prompt.system,
    user: prompt.user,
    schema: JudgeOutput,
    validate: (parsed) => validateJudgeOutput(parsed, input.lines),
  });
}

/** Every generated line of a revision, with its source texts, ready for the judge. */
export function collectJudgeLines(
  profile: Profile,
  documents: {
    resume: TailoredResume;
    coverLetter: CoverLetter | null;
    /** LLM-drafted answers only, keyed by question key. */
    answers: Readonly<Record<string, SourcedText>>;
  },
): JudgeLine[] {
  const sources = profileSources(profile);
  const texts = (ids: readonly string[]) =>
    ids.map((id) => sources.get(id)?.text).filter((t): t is string => t !== undefined);
  const lines: JudgeLine[] = [];
  const { resume, coverLetter, answers } = documents;
  if (resume.summary !== null) {
    lines.push({
      path: "resume:summary",
      text: resume.summary.text,
      sources: texts(resume.summary.sourceIds),
      mayCitePosting: false,
    });
  }
  resume.experience.forEach((role, i) => {
    role.bullets.forEach((b, j) =>
      lines.push({
        path: `resume:experience[${String(i)}].bullets[${String(j)}]`,
        text: b.text,
        sources: texts(b.sourceIds),
        mayCitePosting: false,
      }),
    );
  });
  resume.projects.forEach((project, i) => {
    project.bullets.forEach((b, j) =>
      lines.push({
        path: `resume:projects[${String(i)}].bullets[${String(j)}]`,
        text: b.text,
        sources: texts(b.sourceIds),
        mayCitePosting: false,
      }),
    );
  });
  coverLetter?.paragraphs.forEach((p, i) =>
    lines.push({
      path: `cover_letter:paragraphs[${String(i)}]`,
      text: p.text,
      sources: texts(p.sourceIds),
      mayCitePosting: true,
    }),
  );
  for (const [key, answer] of Object.entries(answers)) {
    lines.push({
      path: `answers:${key}`,
      text: answer.text,
      sources: texts(answer.sourceIds),
      mayCitePosting: true,
    });
  }
  return lines;
}
