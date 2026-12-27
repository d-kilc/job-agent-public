import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  formatIssues,
  parseConfigFile,
  type AnswerBank,
  type Job,
  type Profile,
  type ScoringEvalItem,
  type ScoringEvalLabels,
} from "@job-agent/core";
import { runFilters } from "@job-agent/pipeline";
import { defineCommand } from "citty";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { loadConfig } from "../config-load.ts";
import { readDiscoveryJobs, resolveDiscoveryFile } from "../discovery-files.ts";
import { repoFileReader, resolveRepoRoot } from "../fs.ts";
import { withErrors } from "../run.ts";
import { runScoring } from "../scoring-run.ts";
import { AnswersEvalSet, renderAnswersEval, runAnswersEval } from "./eval-answers.ts";
import {
  ANSWERS_EVAL_CASES,
  EVAL_DIR,
  EVAL_LABELS,
  EVAL_POSTINGS,
  EVAL_RESULTS_DIR,
  readLabels,
  readPostings,
} from "./eval-files.ts";
import { renderMetrics, thresholdMetrics, type LabelledScore } from "./eval-metrics.ts";
import { sampleForEval, toEvalItem, toEvalPosting } from "./eval-sample.ts";
import { tailorEval } from "./eval-tailor.ts";
import { evaluationFileName, renderUsageSummary } from "./evaluate-report.ts";
import { parseScoringOverrides, scoringArgs } from "./evaluate.ts";

export { EVAL_DIR, EVAL_LABELS, EVAL_POSTINGS, EVAL_RESULTS_DIR } from "./eval-files.ts";

const LABELS_HEADER = `# Scoring eval labels. For each posting, set label to apply, maybe or no:
#   apply - you would want a tailored application sent
#   maybe - borderline; you'd look twice
#   no    - you would not apply
# Add a note when the reason isn't obvious. Unlabelled items (label: null) are skipped.
`;

async function writeEvalSet(
  root: string,
  postings: Job[],
  labels: ScoringEvalLabels,
): Promise<void> {
  await mkdir(join(root, EVAL_DIR), { recursive: true });
  await writeFile(join(root, EVAL_POSTINGS), JSON.stringify(postings, null, 2));
  await writeFile(join(root, EVAL_LABELS), LABELS_HEADER + stringifyYaml(labels, { lineWidth: 0 }));
}

const sample = defineCommand({
  meta: {
    name: "sample",
    description:
      "Add postings that pass your filters to evals/scoring for you to label (spread across companies)",
  },
  args: {
    count: { type: "string", description: "How many postings the set should hold (default 50)" },
    from: { type: "string", description: "Discovery file (default: newest in .local/discovery)" },
    seed: { type: "string", description: "Random seed (default 1)" },
    root: scoringArgs.root,
  },
  run({ args }) {
    return withErrors(async () => {
      const root = resolveRepoRoot(args.root);
      const target = Number.parseInt(args.count ?? "50", 10);
      const seed = Number.parseInt(args.seed ?? "1", 10);
      const preferences = await loadConfig(root, "preferences");
      const file = await resolveDiscoveryFile(root, args.from);
      const jobs = await readDiscoveryJobs(file);
      const [labels, postings] = await Promise.all([readLabels(root), readPostings(root)]);

      const existing = new Set(labels.items.map((i) => i.jobId));
      const candidates = jobs.filter((job) => runFilters(job, preferences).passed);
      const added = sampleForEval(candidates, existing, Math.max(0, target - existing.size), seed);
      const items: ScoringEvalItem[] = [...labels.items, ...added.map(toEvalItem)];
      const known = new Set(postings.map((p) => p.id));
      const allPostings = [
        ...postings,
        ...added.filter((j) => !known.has(j.id)).map(toEvalPosting),
      ];
      await writeEvalSet(root, allPostings, { version: 1, items });

      const unlabelled = items.filter((i) => i.label === null).length;
      console.log(
        `${candidates.length} of ${jobs.length} postings pass your filters; added ${added.length}, set now holds ${items.length} (${unlabelled} to label)`,
      );
      console.log(`label them in ${EVAL_LABELS}, then run: pnpm ja eval score`);
    });
  },
});

const score = defineCommand({
  meta: {
    name: "score",
    description:
      "Score every labelled eval posting and report agreement with your labels, the histogram and cost",
  },
  args: {
    threshold: {
      type: "string",
      description: "Threshold to report (default: scoring.minScoreToTailor)",
    },
    json: { type: "boolean", description: "Print the results as JSON" },
    ...scoringArgs,
  },
  run({ args }) {
    return withErrors(async () => {
      const root = resolveRepoRoot(args.root);
      const [profile, preferences, labels, postings] = await Promise.all([
        loadConfig(root, "profile"),
        loadConfig(root, "preferences"),
        readLabels(root),
        readPostings(root),
      ]);
      const threshold =
        args.threshold === undefined
          ? preferences.scoring.minScoreToTailor
          : Number.parseInt(args.threshold, 10);
      const labelled = labels.items.filter(
        (i): i is ScoringEvalItem & { label: NonNullable<ScoringEvalItem["label"]> } =>
          i.label !== null,
      );
      const byId = new Map(postings.map((p) => [p.id, p]));
      const missing = labelled.filter((i) => !byId.has(i.jobId));
      if (missing.length > 0) {
        throw new Error(
          `${missing.length} labelled items have no posting in ${EVAL_POSTINGS}: ${missing.map((m) => m.jobId).join(", ")}`,
        );
      }
      if (labelled.length === 0) {
        throw new Error(
          `no labelled items in ${EVAL_LABELS}; run \`ja eval sample\` and label the postings`,
        );
      }
      const unlabelled = labels.items.length - labelled.length;
      if (unlabelled > 0) console.error(`warning: ${unlabelled} unlabelled items skipped`);

      const jobs = labelled.flatMap((i) => {
        const job = byId.get(i.jobId);
        return job === undefined ? [] : [job];
      });
      const log = (line: string) => {
        console.error(line);
      };
      const run = await runScoring({
        root,
        command: "eval score",
        jobs,
        profile,
        preferences,
        config: parseScoringOverrides(args),
        yes: args.yes === true,
        // The set was sampled from postings that passed the filters, and the eval is about
        // scoring, so the filters are skipped even if preferences changed since.
        source: EVAL_POSTINGS,
        now: () => new Date(),
        log,
        skipFilters: true,
      });

      const scoreById = new Map(run.evaluations.map((e) => [e.jobId, e]));
      const items: LabelledScore[] = labelled.map((i) => ({
        jobId: i.jobId,
        label: i.label,
        effectiveScore: scoreById.get(i.jobId)?.policy?.effectiveScore ?? null,
      }));
      const metrics = thresholdMetrics(items, threshold);
      const result = {
        ranAt: run.startedAt,
        model: run.evaluations.find((e) => e.step !== null)?.step?.model ?? null,
        config: parseScoringOverrides(args),
        threshold,
        metrics,
        usage: run.usage,
        items: items.map((i) => ({ ...i, evaluation: scoreById.get(i.jobId) ?? null })),
      };
      const dir = join(root, EVAL_RESULTS_DIR);
      await mkdir(dir, { recursive: true });
      const out = join(dir, `score-${evaluationFileName(run.startedAt)}`);
      await writeFile(out, JSON.stringify(result, null, 2));

      if (args.json) {
        console.log(JSON.stringify(result));
      } else {
        console.log(renderMetrics(items, threshold));
        console.log("");
        console.log(renderUsageSummary(run));
        console.log(`wrote ${out}`);
      }
      if (run.failed > 0) process.exitCode = 1;
    });
  },
});

/** The committed fictional profile and bank, so the answers eval is reproducible and PII-free. */
async function exampleConfig(root: string): Promise<{ profile: Profile; bank: AnswerBank }> {
  const read = repoFileReader(root);
  const load = async <K extends "profile" | "answers">(kind: K) => {
    const path = `profile/${kind}.example.yaml`;
    const text = await read(path);
    if (text === null) throw new Error(`${path} is missing`);
    const parsed = parseConfigFile(kind, text);
    if (!parsed.ok) throw new Error(`${path}:\n  ${parsed.issues.join("\n  ")}`);
    return parsed.value;
  };
  return { profile: await load("profile"), bank: await load("answers") };
}

const answers = defineCommand({
  meta: {
    name: "answers",
    description:
      "Resolve the committed form-question cases and check source, value and that sensitive ones never reach the LLM (free)",
  },
  args: {
    real: {
      type: "boolean",
      description: "Use your real profile and answer bank instead of the example ones",
    },
    json: { type: "boolean", description: "Print the results as JSON" },
    root: scoringArgs.root,
  },
  run({ args }) {
    return withErrors(async () => {
      const root = resolveRepoRoot(args.root);
      const text = await repoFileReader(root)(ANSWERS_EVAL_CASES);
      if (text === null) throw new Error(`${ANSWERS_EVAL_CASES} is missing`);
      const parsed = AnswersEvalSet.safeParse(parseYaml(text));
      if (!parsed.success) {
        throw new Error(`${ANSWERS_EVAL_CASES}:\n  ${formatIssues(parsed.error).join("\n  ")}`);
      }
      const { profile, bank } =
        args.real === true
          ? { profile: await loadConfig(root, "profile"), bank: await loadConfig(root, "answers") }
          : await exampleConfig(root);
      const results = runAnswersEval(parsed.data, profile, bank);
      if (args.json) console.log(JSON.stringify(results));
      else console.log(renderAnswersEval(results));
      if (results.some((r) => r.problems.length > 0)) process.exitCode = 1;
    });
  },
});

export const evalCommand = defineCommand({
  meta: {
    name: "eval",
    description: "Build and run the evals (score and tailor spend real money; answers is free)",
  },
  subCommands: { sample, score, answers, tailor: tailorEval },
});
