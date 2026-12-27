import { Anthropic, checkBudget } from "@job-agent/llm";
import { confirm } from "./confirm.ts";
import { spentTodayUsd } from "./ledger.ts";

/** Runs above this estimate ask before spending (docs/roadmap.md M3). */
export const CONFIRM_ABOVE_USD = 1;

export const AUTH_HELP =
  "No working Claude API credential. Sign in with `ant auth login` (install: `brew install anthropics/tap/ant`), or export ANTHROPIC_API_KEY.";

/** A free request that proves the credential and the model id before anything is spent. */
export async function preflight(client: Anthropic, model: string): Promise<void> {
  try {
    await client.models.retrieve(model);
  } catch (error) {
    const cause = { cause: error };
    if (error instanceof Anthropic.AuthenticationError) throw new Error(AUTH_HELP, cause);
    if (error instanceof Anthropic.NotFoundError) {
      throw new Error(`unknown model "${model}"`, cause);
    }
    if (error instanceof Anthropic.APIError) {
      throw new Error(`Claude API: ${error.message}`, cause);
    }
    if (error instanceof Error && /authentication method/i.test(error.message)) {
      throw new Error(AUTH_HELP, cause);
    }
    throw error;
  }
}

export interface SpendGuardOptions {
  root: string;
  estimateUsd: number;
  budgetUsd: number;
  /** Named in the confirmation, e.g. "scoring 12 jobs". */
  what: string;
  /** Skip the cost confirmation (never the budget check). */
  yes: boolean;
  now: Date;
  log: (line: string) => void;
}

/**
 * The local spend rules every paid command shares: today's ledger plus the estimate must fit the
 * daily budget, and anything over `CONFIRM_ABOVE_USD` asks first. Returns what was spent today.
 */
export async function guardSpend(options: SpendGuardOptions): Promise<number> {
  const spent = await spentTodayUsd(options.root, options.now);
  const budget = checkBudget(spent, options.estimateUsd, options.budgetUsd);
  if (budget.status === "exceeded") {
    throw new Error(
      `daily LLM budget: $${spent.toFixed(2)} spent today, $${options.estimateUsd.toFixed(2)} planned, limit $${options.budgetUsd.toFixed(2)} (profile/preferences.yaml spend.dailyLlmBudgetUsd). Use --limit, or wait for tomorrow.`,
    );
  }
  if (budget.status === "warn") {
    options.log(`warning: this run brings today's LLM spend past 80% of the daily budget`);
  }
  if (options.estimateUsd > CONFIRM_ABOVE_USD && !options.yes) {
    const ok = await confirm(`Spend about $${options.estimateUsd.toFixed(2)} ${options.what}?`);
    if (!ok) throw new Error("cancelled (pass --yes to skip this prompt)");
  }
  return spent;
}
