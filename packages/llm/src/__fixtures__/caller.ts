import type { StructuredCaller, StructuredRequest, StructuredResponse } from "../structured.ts";

/** A scripted reply with sensible defaults. */
export function reply<T>(
  parsed: T,
  over: Partial<StructuredResponse<T>> = {},
): StructuredResponse<T> {
  return {
    parsed,
    text: JSON.stringify(parsed),
    stopReason: "end_turn",
    refusal: null,
    model: "claude-opus-5-5",
    tokens: {
      inputTokens: 3000,
      outputTokens: 500,
      cacheReadInputTokens: 2000,
      cacheCreationInputTokens: 0,
    },
    ...over,
  };
}

/** A fake caller that returns the scripted replies in order and records the requests. */
export function fakeCaller(replies: StructuredResponse<unknown>[]) {
  const requests: StructuredRequest<never>[] = [];
  const call = ((request: StructuredRequest<never>) => {
    requests.push(request);
    const next = replies.shift();
    if (next === undefined) throw new Error("no more scripted replies");
    return Promise.resolve(next);
  }) as unknown as StructuredCaller;
  return { call, requests };
}

let tick = 0;
export const now = (): Date => new Date(Date.UTC(2026, 11, 15, 12, 0, tick++));
