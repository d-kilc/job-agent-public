import type { LlmUsage } from "@job-agent/core";

/** USD per million tokens. */
export interface ModelPrice {
  inputPerMTok: number;
  outputPerMTok: number;
  cacheReadPerMTok: number;
  /** 5-minute cache writes cost 1.25× input. */
  cacheWritePerMTok: number;
}

/**
 * First-party API list prices, from the claude-api skill's model table (cached 2026-11-03).
 * Keep in sync with the skill when upgrading; the daily budget guard depends on it.
 */
export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-opus-5-5": {
    inputPerMTok: 4,
    outputPerMTok: 20,
    cacheReadPerMTok: 0.2,
    cacheWritePerMTok: 5,
  },
  "claude-opus-5": {
    inputPerMTok: 5,
    outputPerMTok: 25,
    cacheReadPerMTok: 0.5,
    cacheWritePerMTok: 6.25,
  },
  "claude-opus-4-8": {
    inputPerMTok: 5,
    outputPerMTok: 25,
    cacheReadPerMTok: 0.5,
    cacheWritePerMTok: 6.25,
  },
  "claude-sonnet-5-5": {
    inputPerMTok: 2,
    outputPerMTok: 10,
    cacheReadPerMTok: 0.1,
    cacheWritePerMTok: 2.5,
  },
  "claude-sonnet-5": {
    inputPerMTok: 2,
    outputPerMTok: 10,
    cacheReadPerMTok: 0.2,
    cacheWritePerMTok: 2.5,
  },
  "claude-haiku-5-5": {
    inputPerMTok: 0.1,
    outputPerMTok: 0.5,
    cacheReadPerMTok: 0.01,
    cacheWritePerMTok: 0.125,
  },
};

/** The price to assume for a model not in the table: the dearest one we use, so estimates err high. */
const FALLBACK_PRICE_MODEL = "claude-opus-5-5";

export function priceFor(model: string): ModelPrice {
  const price = MODEL_PRICES[model] ?? MODEL_PRICES[FALLBACK_PRICE_MODEL];
  if (price === undefined) throw new Error(`no price for ${FALLBACK_PRICE_MODEL}`);
  return price;
}

export function isKnownModel(model: string): boolean {
  return model in MODEL_PRICES;
}

export type TokenCounts = Omit<LlmUsage, "costUsd">;

/** Cost of one call. Uncached input is `inputTokens` alone: the API reports cache tokens separately. */
export function costUsd(tokens: TokenCounts, model: string): number {
  const p = priceFor(model);
  return (
    (tokens.inputTokens * p.inputPerMTok +
      tokens.outputTokens * p.outputPerMTok +
      tokens.cacheReadInputTokens * p.cacheReadPerMTok +
      tokens.cacheCreationInputTokens * p.cacheWritePerMTok) /
    1_000_000
  );
}

export function usageFrom(tokens: TokenCounts, model: string): LlmUsage {
  return { ...tokens, costUsd: costUsd(tokens, model) };
}

/** Planning figures for a score call before any are measured (docs/llm.md#cost). */
export const SCORE_CALL_ESTIMATE: TokenCounts = {
  inputTokens: 3500,
  outputTokens: 800,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};

/** Planning figures for one tailored application: tailor, judge, cover letter and answers (docs/llm.md#cost). */
export const TAILOR_CALL_ESTIMATE: TokenCounts = {
  inputTokens: 9000,
  outputTokens: 4000,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};
export const JUDGE_CALL_ESTIMATE: TokenCounts = {
  inputTokens: 6000,
  outputTokens: 1500,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};
export const COVER_LETTER_CALL_ESTIMATE: TokenCounts = {
  inputTokens: 8000,
  outputTokens: 1800,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};
export const ANSWERS_CALL_ESTIMATE: TokenCounts = {
  inputTokens: 8000,
  outputTokens: 1500,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};

/** Planning figures for one email classification (the LLM fallback, M8). */
export const CLASSIFY_EMAIL_CALL_ESTIMATE: TokenCounts = {
  inputTokens: 2500,
  outputTokens: 400,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
};

/** The worst case for one application: every step, with the regeneration pass. */
export function estimateApplicationCostUsd(model: string): number {
  const once =
    costUsd(TAILOR_CALL_ESTIMATE, model) +
    costUsd(JUDGE_CALL_ESTIMATE, model) +
    costUsd(COVER_LETTER_CALL_ESTIMATE, model) +
    costUsd(ANSWERS_CALL_ESTIMATE, model);
  return once * 2;
}

export function estimateCostUsd(perCall: TokenCounts, calls: number, model: string): number {
  return costUsd(perCall, model) * calls;
}

export const BUDGET_WARN_FRACTION = 0.8;

export interface BudgetCheck {
  status: "ok" | "warn" | "exceeded";
  remainingUsd: number;
}

/**
 * The daily budget guard: `exceeded` when what's already spent plus what's planned passes the
 * limit, `warn` past 80% of it. Callers refuse to start on `exceeded` (docs/pipeline.md#spend-and-safety-limits).
 */
export function checkBudget(spentUsd: number, plannedUsd: number, limitUsd: number): BudgetCheck {
  const projected = spentUsd + plannedUsd;
  const remainingUsd = Math.max(0, limitUsd - spentUsd);
  if (projected > limitUsd) return { status: "exceeded", remainingUsd };
  if (projected >= limitUsd * BUDGET_WARN_FRACTION) return { status: "warn", remainingUsd };
  return { status: "ok", remainingUsd };
}
