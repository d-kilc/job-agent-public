import { z } from "zod";

export const StepName = z.enum([
  "score",
  "tailor-resume",
  "verify-fidelity",
  "cover-letter",
  "answer-questions",
  "classify-email",
]);
export type StepName = z.infer<typeof StepName>;

export const Effort = z.enum(["low", "medium", "high", "xhigh", "max"]);
export type Effort = z.infer<typeof Effort>;

export const StepConfig = z.object({
  model: z.string().min(1),
  effort: Effort,
  maxTokens: z.number().int().positive(),
  /** Per-request timeout; the long tailoring generations get more than the client default. */
  timeoutMs: z.number().int().positive(),
});
export type StepConfig = z.infer<typeof StepConfig>;

/** Every step runs on Opus 5.5 unless the owner decides otherwise after an eval (docs/llm.md#model-policy). */
export const DEFAULT_MODEL = "claude-opus-5-5";

/** The client default (docs/llm.md#api-usage-rules). */
export const SHORT_TIMEOUT_MS = 120_000;
/** High-effort generation of a whole resume can run for minutes; the tailor Lambda allows 15. */
export const LONG_TIMEOUT_MS = 300_000;

/**
 * Per-step defaults. Effort is the first cost lever; `maxTokens` includes thinking, which is
 * always on for Opus 5.5, so it is well above the size of the structured answer.
 */
export const defaultStepConfigs: Readonly<Record<StepName, StepConfig>> = {
  score: { model: DEFAULT_MODEL, effort: "low", maxTokens: 8192, timeoutMs: SHORT_TIMEOUT_MS },
  "tailor-resume": {
    model: DEFAULT_MODEL,
    effort: "high",
    maxTokens: 32_000,
    timeoutMs: LONG_TIMEOUT_MS,
  },
  "verify-fidelity": {
    model: DEFAULT_MODEL,
    effort: "medium",
    maxTokens: 16_000,
    timeoutMs: LONG_TIMEOUT_MS,
  },
  "cover-letter": {
    model: DEFAULT_MODEL,
    effort: "high",
    maxTokens: 16_000,
    timeoutMs: LONG_TIMEOUT_MS,
  },
  "answer-questions": {
    model: DEFAULT_MODEL,
    effort: "medium",
    maxTokens: 16_000,
    timeoutMs: LONG_TIMEOUT_MS,
  },
  "classify-email": {
    model: DEFAULT_MODEL,
    effort: "low",
    maxTokens: 4096,
    timeoutMs: SHORT_TIMEOUT_MS,
  },
};

/** The step's config with any overrides (for example from `ja eval score --effort medium`) applied. */
export function resolveStepConfig(step: StepName, overrides: Partial<StepConfig> = {}): StepConfig {
  const base = defaultStepConfigs[step];
  return StepConfig.parse({
    model: overrides.model ?? base.model,
    effort: overrides.effort ?? base.effort,
    maxTokens: overrides.maxTokens ?? base.maxTokens,
    timeoutMs: overrides.timeoutMs ?? base.timeoutMs,
  });
}
