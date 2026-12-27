import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { LlmUsage } from "@job-agent/core";
import { z } from "zod";

/** Every local LLM run appends a line here; the daily budget guard reads today's lines back. */
export const LEDGER_FILE = join(".local", "llm-usage.jsonl");

export const LedgerEntry = z.object({
  at: z.iso.datetime({ offset: true }),
  command: z.string(),
  model: z.string(),
  calls: z.number().int().nonnegative(),
  usage: LlmUsage,
});
export type LedgerEntry = z.infer<typeof LedgerEntry>;

export async function appendLedger(root: string, entry: LedgerEntry): Promise<void> {
  const file = join(root, LEDGER_FILE);
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${JSON.stringify(entry)}\n`);
}

/** Parses ledger lines, skipping anything malformed (a bad line must never block a run). */
export function parseLedger(text: string): LedgerEntry[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap((line) => {
      try {
        const parsed = LedgerEntry.safeParse(JSON.parse(line));
        return parsed.success ? [parsed.data] : [];
      } catch {
        return [];
      }
    });
}

/** Dollars spent on the UTC calendar day of `now`. */
export function spentOnDay(entries: readonly LedgerEntry[], now: Date): number {
  const day = now.toISOString().slice(0, 10);
  return entries
    .filter((e) => e.at.slice(0, 10) === day)
    .reduce((sum, e) => sum + e.usage.costUsd, 0);
}

export async function spentTodayUsd(root: string, now: Date): Promise<number> {
  try {
    return spentOnDay(parseLedger(await readFile(join(root, LEDGER_FILE), "utf8")), now);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return 0;
    throw error;
  }
}
