import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { REFUSAL_FALLBACK_BETA, structuredCaller } from "./structured.ts";

const Answer = z.object({ answer: z.number() });

/** A fake client that records the request and returns a canned message. */
function fakeClient(message: Record<string, unknown>) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        parse: (params: Record<string, unknown>, options?: Record<string, unknown>) => {
          calls.push({ ...params, ...(options === undefined ? {} : { $options: options }) });
          return Promise.resolve(message);
        },
      },
    },
  } as unknown as Anthropic;
  return { client, calls };
}

const message = {
  model: "claude-opus-5-5",
  stop_reason: "end_turn",
  stop_details: null,
  content: [{ type: "text", text: '{"answer":4}', parsed_output: { answer: 4 } }],
  parsed_output: { answer: 4 },
  usage: {
    input_tokens: 10,
    output_tokens: 5,
    cache_read_input_tokens: 7,
    cache_creation_input_tokens: null,
  },
};

describe("structuredCaller", () => {
  it("sends the request the way docs/llm.md prescribes", async () => {
    const { client, calls } = fakeClient(message);
    await structuredCaller(client)({
      model: "claude-opus-5-5",
      maxTokens: 1000,
      effort: "low",
      system: [{ text: "instructions", cache: true }, { text: "context" }],
      messages: [{ role: "user", content: "2+2?" }],
      schema: Answer,
    });
    const params = calls[0] ?? {};
    expect(params).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 1000,
      betas: [REFUSAL_FALLBACK_BETA],
      fallbacks: "default",
      system: [
        { type: "text", text: "instructions", cache_control: { type: "ephemeral" } },
        { type: "text", text: "context" },
      ],
      messages: [{ role: "user", content: "2+2?" }],
      output_config: { effort: "low", format: { type: "json_schema" } },
    });
    // Never: thinking config, sampling parameters, tools or forced tool choice.
    for (const key of ["thinking", "temperature", "top_p", "top_k", "tools", "tool_choice"]) {
      expect(params).not.toHaveProperty(key);
    }
    // No per-request timeout was asked for, so the client default applies.
    expect(params).not.toHaveProperty("$options");
  });

  it("passes a per-request timeout as a request option, not in the body", async () => {
    const { client, calls } = fakeClient(message);
    await structuredCaller(client)({
      model: "claude-opus-5-5",
      maxTokens: 1000,
      effort: "high",
      timeoutMs: 300_000,
      system: [{ text: "instructions" }],
      messages: [{ role: "user", content: "2+2?" }],
      schema: Answer,
    });
    expect(calls[0]).toMatchObject({ $options: { timeout: 300_000 } });
    expect(calls[0]).not.toHaveProperty("timeout");
  });

  it("maps the response and treats missing cache counts as zero", async () => {
    const { client } = fakeClient(message);
    const response = await structuredCaller(client)({
      model: "claude-opus-5-5",
      maxTokens: 1000,
      effort: "low",
      system: [],
      messages: [{ role: "user", content: "2+2?" }],
      schema: Answer,
    });
    expect(response).toEqual({
      parsed: { answer: 4 },
      text: '{"answer":4}',
      stopReason: "end_turn",
      refusal: null,
      model: "claude-opus-5-5",
      tokens: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadInputTokens: 7,
        cacheCreationInputTokens: 0,
      },
    });
  });

  it("surfaces refusal details", async () => {
    const { client } = fakeClient({
      ...message,
      stop_reason: "refusal",
      stop_details: { type: "refusal", category: "cyber", explanation: "nope" },
      parsed_output: null,
      content: [],
    });
    const response = await structuredCaller(client)({
      model: "claude-opus-5-5",
      maxTokens: 1000,
      effort: "low",
      system: [],
      messages: [{ role: "user", content: "x" }],
      schema: Answer,
    });
    expect(response.refusal).toEqual({ category: "cyber", explanation: "nope" });
    expect(response.parsed).toBeNull();
  });
});
