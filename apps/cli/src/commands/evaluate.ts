import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Effort } from "@job-agent/llm";
import { defineCommand } from "citty";
import { loadConfig } from "../config-load.ts";
import { readDiscoveryJobs, resolveDiscoveryFile } from "../discovery-files.ts";
import { resolveRepoRoot } from "../fs.ts";
import { withErrors } from "../run.ts";
import { runScoring } from "../scoring-run.ts";
import {
  evaluationFileName,
  renderFilterSummary,
  renderRankedTable,
  renderUsageSummary,
} from "./evaluate-report.ts";

export const EVALUATIONS_DIR = join(".local", "evaluations");

/** Shared scoring overrides for `ja evaluate` and `ja eval score`. */
export const scoringArgs = {
  model: { type: "string", description: "Scoring model (default: the step config, Opus 5.5)" },
  effort: { type: "string", description: `Effort: ${Effort.options.join(" | ")} (default: low)` },
  yes: { type: "boolean", description: "Don't ask before spending more than $1" },
  root: { type: "string", description: "Repository root (default: found from cwd or $JA_ROOT)" },
} as const;

export function parseScoringOverrides(args: { model?: string; effort?: string }) {
  const effort = args.effort === undefined ? undefined : Effort.safeParse(args.effort);
  if (effort !== undefined && !effort.success) {
    throw new Error(`--effort must be one of ${Effort.options.join(", ")}, got "${args.effort}"`);
  }
  return {
    ...(args.model === undefined ? {} : { model: args.model }),
    ...(effort === undefined ? {} : { effort: effort.data }),
  };
}

export const evaluate = defineCommand({
  meta: {
    name: "evaluate",
    description:
      "Filter the latest discovery file, score the survivors with Claude, and print a ranked table",
  },
  args: {
    from: { type: "string", description: "Discovery file (default: newest in .local/discovery)" },
    limit: { type: "string", description: "Score at most N jobs that pass the filters" },
    json: { type: "boolean", description: "Print the full run as JSON instead of tables" },
    ...scoringArgs,
  },
  run({ args }) {
    return withErrors(async () => {
      const root = resolveRepoRoot(args.root);
      const limit = args.limit === undefined ? undefined : Number.parseInt(args.limit, 10);
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
        throw new Error(`--limit must be a non-negative integer, got "${args.limit}"`);
      }
      const [profile, preferences] = await Promise.all([
        loadConfig(root, "profile"),
        loadConfig(root, "preferences"),
      ]);
      const file = await resolveDiscoveryFile(root, args.from);
      const jobs = await readDiscoveryJobs(file);
      const log = (line: string) => {
        console.error(line);
      };

      const run = await runScoring({
        root,
        command: "evaluate",
        jobs,
        profile,
        preferences,
        config: parseScoringOverrides(args),
        yes: args.yes === true,
        limit,
        source: basename(file),
        now: () => new Date(),
        log,
      });

      const dir = join(root, EVALUATIONS_DIR);
      await mkdir(dir, { recursive: true });
      const out = join(dir, evaluationFileName(run.startedAt));
      await writeFile(out, JSON.stringify(run, null, 2));

      if (args.json) {
        console.log(JSON.stringify(run));
      } else {
        console.log(renderFilterSummary(run));
        console.log("");
        console.log(renderRankedTable(run));
        console.log("");
        console.log(renderUsageSummary(run));
        console.log(`wrote ${out}`);
      }
      if (run.failed > 0) process.exitCode = 1;
    });
  },
});
