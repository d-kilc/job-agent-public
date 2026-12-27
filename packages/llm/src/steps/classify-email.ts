import type { InboundEmail, LlmStepResult } from "@job-agent/core";
import { resolveStepConfig, type StepConfig } from "../config.ts";
import {
  CLASSIFY_EMAIL_PROMPT_VERSION,
  ClassifyEmailOutput,
  buildClassifyEmailPrompt,
} from "../prompts/classify-email.ts";
import type { StructuredCaller } from "../structured.ts";
import { runStep, type Validated } from "./run.ts";

export interface ClassifyEmailDeps {
  call: StructuredCaller;
  now: () => Date;
  config?: Partial<StepConfig>;
}

function blankToNull(value: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed.slice(0, 120);
}

function validate(parsed: ClassifyEmailOutput | null): Validated<ClassifyEmailOutput> {
  if (parsed === null) return { ok: false, issues: ["output was not JSON matching the schema"] };
  const result = ClassifyEmailOutput.safeParse(parsed);
  if (!result.success) return { ok: false, issues: result.error.issues.map((i) => i.message) };
  return {
    ok: true,
    value: {
      kind: result.data.kind,
      company: blankToNull(result.data.company),
      jobTitle: blankToNull(result.data.jobTitle),
    },
  };
}

/**
 * The email classification fallback (docs/llm.md#classify-email-m8): only for emails no rule
 * claims. One structured call with no tools; the answer is a kind and two hints, never a code and
 * never an action. What the kind does is decided by `packages/pipeline`, which only suggests a
 * status change for an LLM-classified email.
 */
export function classifyEmail(
  deps: ClassifyEmailDeps,
  email: Pick<InboundEmail, "fromAddress" | "fromName" | "subject" | "text">,
): Promise<LlmStepResult<ClassifyEmailOutput>> {
  const prompt = buildClassifyEmailPrompt(email);
  return runStep({
    call: deps.call,
    now: deps.now,
    config: resolveStepConfig("classify-email", deps.config),
    promptVersion: CLASSIFY_EMAIL_PROMPT_VERSION,
    system: prompt.system,
    user: prompt.user,
    schema: ClassifyEmailOutput,
    validate,
  });
}
