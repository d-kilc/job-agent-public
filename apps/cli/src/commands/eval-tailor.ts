import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  isoDay,
  newApplication,
  resumePageLimit,
  transition,
  type ConfigFile,
  type ConfigFileKind,
  type DocumentRevision,
  type Job,
  type ScoringEvalLabels,
} from "@job-agent/core";
import { createQuestionsFetcher, savePosting } from "@job-agent/pipeline";
import { createMemoryStore, type ConfigLoader, type Store } from "@job-agent/store";
import { defineCommand } from "citty";
import { loadConfig } from "../config-load.ts";
import { readDiscoveryJobs } from "../discovery-files.ts";
import { resolveRepoRoot } from "../fs.ts";
import { withErrors } from "../run.ts";
import { runTailoring } from "../tailor-run.ts";
import {
  EVAL_POSTINGS,
  EVAL_RESULTS_DIR,
  TAILOR_EVAL_POSTINGS,
  readLabels,
  readPostings,
} from "./eval-files.ts";
import {
  renderTailorEval,
  summarizeTailorEval,
  type TailorEvalItem,
} from "./eval-tailor-report.ts";
import { evaluationFileName } from "./evaluate-report.ts";

/**
 * The postings a tailoring eval runs against: the dedicated set when it exists, otherwise the
 * scoring postings you labelled `apply` (then `maybe`), so the eval covers the jobs you would
 * actually want to apply to. Order is kept so repeated runs hit the same postings.
 */
export function pickTailorPostings(
  dedicated: readonly Job[],
  scoring: { postings: readonly Job[]; labels: ScoringEvalLabels },
  limit: number,
): { jobs: Job[]; source: string } {
  if (dedicated.length > 0) {
    return { jobs: dedicated.slice(0, limit), source: TAILOR_EVAL_POSTINGS };
  }
  const byId = new Map(scoring.postings.map((p) => [p.id, p]));
  const labelled = (label: "apply" | "maybe") =>
    scoring.labels.items.flatMap((item) => {
      const job = byId.get(item.jobId);
      return item.label === label && job !== undefined ? [job] : [];
    });
  return {
    jobs: [...labelled("apply"), ...labelled("maybe")].slice(0, limit),
    source: `${EVAL_POSTINGS} (labelled apply, then maybe)`,
  };
}

/**
 * Puts each posting into a store the way discovery and evaluation would have, ending in
 * `tailoring`, so `runTailor` sees exactly the state the queue hands it in the cloud.
 */
export async function seedTailorEval(
  store: Store,
  jobs: readonly Job[],
  at: string,
): Promise<void> {
  for (const job of jobs) {
    await store.jobs.create(job);
    await savePosting(store, job);
    const scored = transition(newApplication(job.id, at), "scored", { at, actor: "system" });
    const tailoring = transition(scored, "tailoring", { at, actor: "system" });
    await store.applications.create(tailoring);
  }
}

/** The local config files, served through the loader interface the question fetcher expects. */
export function localConfig(files: ConfigFile): ConfigLoader {
  return {
    load<K extends ConfigFileKind>(kind: K) {
      return Promise.resolve({ value: files[kind], etag: "local" });
    },
  };
}

export const tailorEval = defineCommand({
  meta: {
    name: "tailor",
    description:
      "Tailor eval postings with your real profile in memory and report fidelity, page counts and cost (spends money)",
  },
  args: {
    limit: { type: "string", description: "How many postings to tailor (default 10)" },
    from: {
      type: "string",
      description: `A discovery file to take postings from (default: ${TAILOR_EVAL_POSTINGS}, else the scoring eval's apply/maybe postings)`,
    },
    yes: { type: "boolean", description: "Don't ask before spending more than $1" },
    typst: { type: "string", description: "Path to the typst binary (default: found)" },
    json: { type: "boolean", description: "Print the results as JSON" },
    root: { type: "string", description: "Repository root (default: found from cwd or $JA_ROOT)" },
  },
  run({ args }) {
    return withErrors(async () => {
      const root = resolveRepoRoot(args.root);
      const limit = Number.parseInt(args.limit ?? "10", 10);
      if (!Number.isInteger(limit) || limit < 1)
        throw new Error("--limit must be a positive integer");
      const [profile, preferences, answers, companies] = await Promise.all([
        loadConfig(root, "profile"),
        loadConfig(root, "preferences"),
        loadConfig(root, "answers"),
        loadConfig(root, "companies"),
      ]);
      const picked =
        args.from === undefined
          ? pickTailorPostings(
              await readPostings(root, TAILOR_EVAL_POSTINGS),
              { postings: await readPostings(root), labels: await readLabels(root) },
              limit,
            )
          : { jobs: (await readDiscoveryJobs(args.from)).slice(0, limit), source: args.from };
      if (picked.jobs.length === 0) {
        throw new Error(
          `no postings to tailor: add ${TAILOR_EVAL_POSTINGS}, label scoring postings apply, or pass --from`,
        );
      }
      const log = (line: string) => {
        console.error(line);
      };
      log(`${String(picked.jobs.length)} posting(s) from ${picked.source}`);

      const now = () => new Date();
      const store = createMemoryStore();
      await seedTailorEval(store, picked.jobs, now().toISOString());
      const outcome = await runTailoring({
        root,
        command: "eval tailor",
        store,
        jobIds: picked.jobs.map((j) => j.id),
        profile,
        preferences,
        bank: answers,
        fetchQuestions: createQuestionsFetcher(
          localConfig({ profile, preferences, answers, companies }),
          { fetch },
        ),
        yes: args.yes === true,
        typst: args.typst,
        // The memory store starts empty: mirror today's ledger spend so the budget check holds.
        onSpent: async (spent) => {
          await store.counters.addLlmSpend(isoDay(now()), spent, 0);
        },
        now,
        log,
      });

      const stamp = evaluationFileName(outcome.startedAt).replace(/\.json$/, "");
      const dir = join(root, EVAL_RESULTS_DIR, `tailor-${stamp}`);
      await mkdir(dir, { recursive: true });
      const items: TailorEvalItem[] = [];
      for (const [index, job] of picked.jobs.entries()) {
        const result = outcome.results[index];
        if (result === undefined) continue;
        let revision: DocumentRevision | null = null;
        if (
          (result.outcome === "ready_for_review" || result.outcome === "needs_attention") &&
          result.rev !== null
        ) {
          revision = await store.revisions.get(job.id, result.rev);
          await writePdfs(store, dir, job, revision);
        }
        items.push({
          jobId: job.id,
          title: job.title,
          companyName: job.companyName,
          result,
          revision,
        });
      }
      const pageLimit = resumePageLimit(profile, now());
      const summary = summarizeTailorEval(items, pageLimit);
      const report = {
        ranAt: outcome.startedAt,
        model: outcome.model,
        source: picked.source,
        pageLimit,
        summary,
        usage: outcome.usage,
        calls: outcome.calls,
        items,
      };
      const out = join(root, EVAL_RESULTS_DIR, `tailor-${stamp}.json`);
      await writeFile(out, JSON.stringify(report, null, 2));

      if (args.json) {
        console.log(JSON.stringify(report));
      } else {
        console.log(renderTailorEval(items, pageLimit));
        console.log(`wrote ${out} and the PDFs under ${dir}`);
      }
      if (summary.violationsReachingReview > 0 || summary.overPageLimit > 0) process.exitCode = 1;
    });
  },
});

async function writePdfs(
  store: Store,
  dir: string,
  job: Job,
  revision: DocumentRevision | null,
): Promise<void> {
  if (revision === null) return;
  const base = `${job.id.replaceAll(/[^A-Za-z0-9_-]/g, "_")}-rev${String(revision.rev)}`;
  for (const [suffix, key] of [
    ["resume.pdf", revision.files.resumePdf],
    ["cover-letter.pdf", revision.files.coverLetterPdf],
    ["fidelity.json", revision.files.fidelityJson],
  ] as const) {
    if (key === null) continue;
    const bytes = await store.objects.getBytes(key);
    if (bytes !== null) await writeFile(join(dir, `${base}-${suffix}`), bytes);
  }
}
