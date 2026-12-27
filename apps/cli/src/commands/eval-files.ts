import { join } from "node:path";
import { Job, ScoringEvalLabels, formatIssues } from "@job-agent/core";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { repoFileReader } from "../fs.ts";

/** The committed eval sets (docs/llm.md#evals) and where runs write their results. */
export const EVAL_DIR = join("evals", "scoring");
export const EVAL_POSTINGS = join(EVAL_DIR, "postings.json");
export const EVAL_LABELS = join(EVAL_DIR, "labels.yaml");
export const TAILOR_EVAL_POSTINGS = join("evals", "tailoring", "postings.json");
export const ANSWERS_EVAL_CASES = join("evals", "answers", "cases.yaml");
export const EVAL_RESULTS_DIR = join(".local", "evals");

export async function readLabels(root: string): Promise<ScoringEvalLabels> {
  const text = await repoFileReader(root)(EVAL_LABELS);
  if (text === null) return { version: 1, items: [] };
  const parsed = ScoringEvalLabels.safeParse(parseYaml(text));
  if (!parsed.success)
    throw new Error(`${EVAL_LABELS}:\n  ${formatIssues(parsed.error).join("\n  ")}`);
  return parsed.data;
}

/** The postings of an eval set (`Job[]` as `ja eval sample` writes them), or [] when the file is absent. */
export async function readPostings(root: string, path = EVAL_POSTINGS): Promise<Job[]> {
  const text = await repoFileReader(root)(path);
  if (text === null) return [];
  const parsed = z.array(Job).safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`${path}:\n  ${formatIssues(parsed.error).join("\n  ")}`);
  return parsed.data;
}
