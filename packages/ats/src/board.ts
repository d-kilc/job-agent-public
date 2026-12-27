import type { Company, Job } from "@job-agent/core";
import type { z } from "zod";
import { fetchJson } from "./http.ts";
import type { DiscoveryDeps, ListJobsResult } from "./types.ts";

/** The outcome of validating a list response's envelope and pulling out the raw postings. */
export type ExtractedPostings = { ok: true; items: unknown[] } | { ok: false; message: string };

/** Turns a zod envelope result into `ExtractedPostings`. */
export function extracted<T>(
  result: z.ZodSafeParseResult<T>,
  items: (data: T) => unknown[],
): ExtractedPostings {
  if (result.success) return { ok: true, items: items(result.data) };
  return { ok: false, message: result.error.issues.map((issue) => issue.message).join("; ") };
}

/** A payload that doesn't look like the ATS's list response at all (not a per-job problem). */
export class BoardSchemaError extends Error {
  constructor(url: string, issues: string) {
    super(`unexpected payload from ${url}: ${issues}`);
    this.name = "BoardSchemaError";
  }
}

/**
 * Fetches a board and normalises its postings, isolating failures per posting: a job that fails
 * its schema or normaliser is counted in `skipped` and the rest still come through.
 */
export async function listBoard<Raw>(options: {
  url: string;
  company: Company;
  deps: DiscoveryDeps;
  /** Extracts the raw posting array from the response, validating only the envelope. */
  extract: (payload: unknown) => ExtractedPostings;
  jobSchema: z.ZodType<Raw>;
  normalize: (raw: Raw, company: Company, now: Date) => Job | null;
}): Promise<ListJobsResult> {
  const payload = await fetchJson(options.url, options.deps);
  const envelope = options.extract(payload);
  if (!envelope.ok) throw new BoardSchemaError(options.url, envelope.message);
  const now = options.deps.now();
  const jobs: Job[] = [];
  let skipped = 0;
  for (const item of envelope.items) {
    const parsed = options.jobSchema.safeParse(item);
    if (!parsed.success) {
      skipped++;
      continue;
    }
    try {
      const job = options.normalize(parsed.data, options.company, now);
      if (job !== null) jobs.push(job);
    } catch {
      skipped++;
    }
  }
  return { jobs, skipped };
}
