import type Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import type { Effort } from "./config.ts";
import type { TokenCounts } from "./usage.ts";

/** Server-side refusal fallback: a policy decline is retried on a fallback model in the same call. */
export const REFUSAL_FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** A system prompt block. `cache` marks the end of a stable prefix worth caching. */
export interface SystemBlock {
  text: string;
  cache?: boolean;
}

export interface StructuredRequest<S extends z.ZodType> {
  model: string;
  maxTokens: number;
  effort: Effort;
  /** Per-request timeout in milliseconds; omitted, the client's default applies. */
  timeoutMs?: number;
  /** Stable content first: instructions, then per-run context, then nothing that varies per call. */
  system: readonly SystemBlock[];
  messages: readonly { role: "user" | "assistant"; content: string }[];
  schema: S;
}

export interface StructuredResponse<T> {
  /** null when the text didn't parse against the schema. */
  parsed: T | null;
  /** The raw text, for the "fix your output" retry and for diagnostics. */
  text: string;
  stopReason: string | null;
  refusal: { category: string | null; explanation: string | null } | null;
  /** The model that answered, after any server-side fallback. */
  model: string;
  tokens: TokenCounts;
}

/** One structured-output request. Steps depend on this, so tests can inject a fake. */
export type StructuredCaller = <S extends z.ZodType>(
  request: StructuredRequest<S>,
) => Promise<StructuredResponse<z.infer<S>>>;

/**
 * Binds the SDK: `beta.messages.parse` with the zod output format, effort, prompt caching on the
 * marked system blocks and the refusal fallback. No `thinking` (always on for Opus 5.5), no
 * sampling parameters, no tools (docs/llm.md#api-usage-rules).
 */
export function structuredCaller(client: Anthropic): StructuredCaller {
  return async (request) => {
    const response = await client.beta.messages.parse(
      {
        model: request.model,
        max_tokens: request.maxTokens,
        betas: [REFUSAL_FALLBACK_BETA],
        fallbacks: "default",
        system: request.system.map((block) => ({
          type: "text" as const,
          text: block.text,
          ...(block.cache === true ? { cache_control: { type: "ephemeral" as const } } : {}),
        })),
        messages: request.messages.map((m) => ({ role: m.role, content: m.content })),
        output_config: {
          effort: request.effort,
          format: betaZodOutputFormat(request.schema),
        },
      },
      request.timeoutMs === undefined ? undefined : { timeout: request.timeoutMs },
    );
    const text = response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("");
    return {
      parsed: response.parsed_output,
      text,
      stopReason: response.stop_reason,
      refusal: response.stop_details
        ? {
            category: response.stop_details.category ?? null,
            explanation: response.stop_details.explanation ?? null,
          }
        : null,
      model: response.model,
      tokens: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        cacheReadInputTokens: response.usage.cache_read_input_tokens ?? 0,
        cacheCreationInputTokens: response.usage.cache_creation_input_tokens ?? 0,
      },
    };
  };
}
