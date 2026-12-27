import type { Job, ScoringEvalItem } from "@job-agent/core";

/** A small deterministic PRNG (mulberry32) so a seed reproduces the same sample. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const a = copy[i];
    const b = copy[j];
    if (a !== undefined && b !== undefined) {
      copy[i] = b;
      copy[j] = a;
    }
  }
  return copy;
}

/**
 * Picks `count` postings for the owner to label, spread across companies (round-robin over a
 * shuffled company order) and skipping anything already in the set. Deterministic for a seed.
 */
export function sampleForEval(
  candidates: readonly Job[],
  existingIds: ReadonlySet<string>,
  count: number,
  seed = 1,
): Job[] {
  const random = seededRandom(seed);
  const byCompany = new Map<string, Job[]>();
  for (const job of candidates) {
    if (existingIds.has(job.id)) continue;
    const list = byCompany.get(job.companyToken) ?? [];
    list.push(job);
    byCompany.set(job.companyToken, list);
  }
  const companies = shuffle([...byCompany.keys()].sort(), random);
  const queues = new Map(companies.map((c) => [c, shuffle(byCompany.get(c) ?? [], random)]));
  const picked: Job[] = [];
  while (picked.length < count) {
    let progressed = false;
    for (const company of companies) {
      const next = queues.get(company)?.shift();
      if (next === undefined) continue;
      picked.push(next);
      progressed = true;
      if (picked.length >= count) break;
    }
    if (!progressed) break;
  }
  return picked;
}

export function toEvalItem(job: Job): ScoringEvalItem {
  return {
    jobId: job.id,
    title: job.title,
    company: job.companyName,
    url: job.postingUrl,
    label: null,
  };
}

/** The posting as stored in evals/scoring/postings.json: the HTML is dropped to keep the file small. */
export function toEvalPosting(job: Job): Job {
  return { ...job, descriptionHtml: "" };
}
