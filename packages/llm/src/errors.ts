/** The model (and every server-side fallback) declined the request. Never retried in a loop. */
export class LlmRefusalError extends Error {
  readonly category: string | null;
  readonly explanation: string | null;

  constructor(category: string | null, explanation: string | null) {
    super(`model refused the request (category: ${category ?? "unknown"})`);
    this.name = "LlmRefusalError";
    this.category = category;
    this.explanation = explanation;
  }
}

export type LlmOutputFailure = "max_tokens" | "invalid_output" | "unexpected_stop";

/** The response couldn't be used: cut off, not valid against the schema, or an unexpected stop. */
export class LlmOutputError extends Error {
  readonly failure: LlmOutputFailure;
  readonly issues: readonly string[];

  constructor(failure: LlmOutputFailure, issues: readonly string[] = []) {
    super(`unusable model output (${failure})${issues.length > 0 ? `: ${issues.join("; ")}` : ""}`);
    this.name = "LlmOutputError";
    this.failure = failure;
    this.issues = issues;
  }
}

/** A call was refused locally because it would exceed the daily budget. */
export class LlmBudgetError extends Error {
  constructor(spentUsd: number, plannedUsd: number, limitUsd: number) {
    super(
      `daily LLM budget would be exceeded: spent $${spentUsd.toFixed(2)} + planned $${plannedUsd.toFixed(2)} > $${limitUsd.toFixed(2)}`,
    );
    this.name = "LlmBudgetError";
  }
}
