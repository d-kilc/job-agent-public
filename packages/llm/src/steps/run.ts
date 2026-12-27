import { addUsage, type LlmStepResult, type LlmUsage } from "@job-agent/core";
import type { z } from "zod";
import type { StepConfig } from "../config.ts";
import { LlmOutputError, LlmRefusalError } from "../errors.ts";
import type { StructuredCaller, StructuredResponse, SystemBlock } from "../structured.ts";
import { usageFrom } from "../usage.ts";

export type Validated<T> = { ok: true; value: T } | { ok: false; issues: string[] };

export interface RunStepInput<S extends z.ZodType, T> {
  call: StructuredCaller;
  now: () => Date;
  config: StepConfig;
  promptVersion: string;
  system: SystemBlock[];
  user: string;
  /** The plain schema the model fills in (types only; ranges and ids are checked by `validate`). */
  schema: S;
  /**
   * Turns the parsed answer into the step's output, or lists what's wrong for the retry. Issues on
   * the last attempt fail the step, so report there only what makes the output unusable.
   */
  validate: (parsed: z.infer<S> | null, attempt: { last: boolean }) => Validated<T>;
}

/** Refusals and cut-off answers are errors, never silently used (docs/llm.md#api-usage-rules). */
export function checkStop(response: StructuredResponse<unknown>): void {
  if (response.stopReason === "refusal") {
    throw new LlmRefusalError(
      response.refusal?.category ?? null,
      response.refusal?.explanation ?? null,
    );
  }
  if (response.stopReason === "max_tokens") throw new LlmOutputError("max_tokens");
  if (response.stopReason !== "end_turn") {
    throw new LlmOutputError("unexpected_stop", [String(response.stopReason)]);
  }
}

const MAX_ATTEMPTS = 2;

const ZERO_TOKENS = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};

/**
 * One structured-output call with a single "fix your output" retry when the answer fails
 * validation: the model's answer and the issues are appended to the conversation and it is asked
 * once more. Usage is summed over the attempts and the answering model is recorded.
 */
export async function runStep<S extends z.ZodType, T>(
  input: RunStepInput<S, T>,
): Promise<LlmStepResult<T>> {
  const started = input.now();
  const messages: { role: "user" | "assistant"; content: string }[] = [
    { role: "user", content: input.user },
  ];
  let usage: LlmUsage = usageFrom(ZERO_TOKENS, input.config.model);
  let issues: string[] = [];
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const response = await input.call({
      model: input.config.model,
      maxTokens: input.config.maxTokens,
      effort: input.config.effort,
      timeoutMs: input.config.timeoutMs,
      system: input.system,
      messages,
      schema: input.schema,
    });
    usage = addUsage(usage, usageFrom(response.tokens, response.model));
    checkStop(response);

    const validated = input.validate(response.parsed, { last: attempt === MAX_ATTEMPTS });
    if (validated.ok) {
      return {
        output: validated.value,
        model: response.model,
        promptVersion: input.promptVersion,
        usage,
        attempts: attempt,
        durationMs: Math.max(0, input.now().getTime() - started.getTime()),
      };
    }
    issues = validated.issues;
    messages.push(
      { role: "assistant", content: response.text === "" ? "(empty answer)" : response.text },
      {
        role: "user",
        content: `Your previous answer failed validation:\n- ${issues.join("\n- ")}\nReturn the corrected answer only.`,
      },
    );
  }
  throw new LlmOutputError("invalid_output", issues);
}

/** Caps a list of issues so a retry prompt stays readable. */
export function capIssues(issues: string[], max = 25): string[] {
  return issues.length > max
    ? [...issues.slice(0, max), `(${String(issues.length - max)} more issues not shown)`]
    : issues;
}
