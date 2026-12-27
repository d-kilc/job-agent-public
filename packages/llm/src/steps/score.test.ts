import { describe, expect, it } from "vitest";
import { exampleJob, examplePreferences, exampleProfile } from "../__fixtures__/example.ts";
import { LlmOutputError, LlmRefusalError } from "../errors.ts";
import { SCORE_PROMPT_VERSION } from "../prompts/score.ts";
import type { StructuredCaller, StructuredRequest, StructuredResponse } from "../structured.ts";
import { createScorer, scoreJob } from "./score.ts";

const context = { profile: exampleProfile(), preferences: examplePreferences() };

const good = {
  score: 82,
  summary: "Good fit. One gap.",
  strengths: ["Ledger work [acme-ledger-rewrite]"],
  gaps: ["No Go in production"],
  dealBreakers: [],
};

function reply(over: Partial<StructuredResponse<unknown>> = {}): StructuredResponse<unknown> {
  return {
    parsed: good,
    text: JSON.stringify(good),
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
function fakeCaller(replies: StructuredResponse<unknown>[]) {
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
const now = () => new Date(Date.UTC(2026, 11, 15, 12, 0, tick++));

describe("scoreJob", () => {
  it("returns the validated score with provenance and cost", async () => {
    const { call, requests } = fakeCaller([reply()]);
    const result = await scoreJob({ call, now }, context, exampleJob());
    expect(result.output).toMatchObject({ ...good, model: "claude-opus-5-5" });
    expect(result.output.scoredAt).toMatch(/^2026-12-15T12:00:/);
    expect(result).toMatchObject({
      model: "claude-opus-5-5",
      promptVersion: SCORE_PROMPT_VERSION,
      attempts: 1,
      usage: { inputTokens: 3000, outputTokens: 500, cacheReadInputTokens: 2000 },
    });
    // 3000 × $4 + 500 × $20 + 2000 × $0.20, per million
    expect(result.usage.costUsd).toBeCloseTo(0.0224, 6);
    expect(requests[0]).toMatchObject({ model: "claude-opus-5-5", effort: "low", maxTokens: 8192 });
    expect(requests[0]?.messages).toHaveLength(1);
  });

  it("applies config overrides for model and effort", async () => {
    const { call, requests } = fakeCaller([reply({ model: "claude-haiku-5-5" })]);
    const result = await scoreJob(
      { call, now, config: { model: "claude-haiku-5-5", effort: "medium" } },
      context,
      exampleJob(),
    );
    expect(requests[0]).toMatchObject({ model: "claude-haiku-5-5", effort: "medium" });
    expect(result.model).toBe("claude-haiku-5-5");
  });

  it("retries once with the validation issues when the output is out of range", async () => {
    const bad = { ...good, score: 120 };
    const { call, requests } = fakeCaller([
      reply({ parsed: bad, text: JSON.stringify(bad) }),
      reply(),
    ]);
    const result = await scoreJob({ call, now }, context, exampleJob());
    expect(result.attempts).toBe(2);
    expect(result.usage.inputTokens).toBe(6000); // both attempts are paid for
    const retry = requests[1]?.messages ?? [];
    expect(retry).toHaveLength(3);
    expect(retry[1]).toEqual({ role: "assistant", content: JSON.stringify(bad) });
    expect(retry[2]?.content).toContain("score:");
  });

  it("gives up after the single retry", async () => {
    const { call } = fakeCaller([reply({ parsed: null }), reply({ parsed: null })]);
    await expect(scoreJob({ call, now }, context, exampleJob())).rejects.toBeInstanceOf(
      LlmOutputError,
    );
  });

  it("treats a refusal as an error, never as a score, and does not retry", async () => {
    const { call, requests } = fakeCaller([
      reply({
        parsed: null,
        stopReason: "refusal",
        refusal: { category: "general_harms", explanation: "declined" },
      }),
    ]);
    const error = await scoreJob({ call, now }, context, exampleJob()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmRefusalError);
    expect((error as LlmRefusalError).category).toBe("general_harms");
    expect(requests).toHaveLength(1);
  });

  it("treats a cut-off answer as an error", async () => {
    const { call } = fakeCaller([reply({ parsed: null, stopReason: "max_tokens" })]);
    const error = await scoreJob({ call, now }, context, exampleJob()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmOutputError);
    expect((error as LlmOutputError).failure).toBe("max_tokens");
  });
});

describe("createScorer", () => {
  it("sends the same system prefix for every job", async () => {
    const { call, requests } = fakeCaller([reply(), reply()]);
    const scorer = createScorer({ call, now }, context);
    await scorer(exampleJob());
    await scorer(exampleJob({ title: "Platform Engineer", externalId: "2" }));
    expect(requests[0]?.system).toEqual(requests[1]?.system);
  });
});
