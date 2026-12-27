import type {
  Company,
  DiscoveryAts,
  DiscoveryCompanyResult,
  DiscoveryErrorKind,
  DiscoveryRunResult,
  Job,
} from "@job-agent/core";
import { ashbyClient } from "./ashby/client.ts";
import { BoardSchemaError } from "./board.ts";
import { greenhouseClient } from "./greenhouse/client.ts";
import { AtsHttpError } from "./http.ts";
import { leverClient } from "./lever/client.ts";
import type { DiscoveryClient, DiscoveryDeps } from "./types.ts";

/** Dispatch table: `discoverAll` picks the client from `company.ats`. */
export const discoveryClients: Record<DiscoveryAts, DiscoveryClient> = {
  greenhouse: greenhouseClient,
  lever: leverClient,
  ashby: ashbyClient,
};

/** Run at most this many boards at once (docs/ats.md). */
export const DISCOVERY_CONCURRENCY = 4;

export interface DiscoverAllOptions {
  /** Override the clients, for tests. */
  clients?: Partial<Record<DiscoveryAts, DiscoveryClient>>;
  concurrency?: number;
  /**
   * Called with each company's outcome and jobs as soon as its board is fetched. When given, the
   * jobs are handed over here and not kept: `jobs` in the result is empty, so memory is bounded
   * by the boards in flight rather than every posting from every company (a full run holds
   * gigabytes of descriptions otherwise).
   */
  onCompany?: (result: DiscoveryCompanyResult, jobs: Job[]) => Promise<void>;
}

export interface DiscoverAllResult {
  run: DiscoveryRunResult;
  /** Every normalised job from every company that succeeded; empty when `onCompany` is given. */
  jobs: Job[];
}

function classify(error: unknown): DiscoveryCompanyResult["error"] {
  if (error instanceof AtsHttpError) {
    const kind: DiscoveryErrorKind = error.kind;
    return { kind, message: error.message, status: error.status };
  }
  if (error instanceof BoardSchemaError) return { kind: "schema", message: error.message };
  return { kind: "unknown", message: error instanceof Error ? error.message : String(error) };
}

/** Runs `fn` over `items` with at most `limit` in flight, preserving input order in the results. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await fn(item, index);
    }
  };
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker);
  await Promise.all(workers);
  return results;
}

/** Discovers one company's postings; never throws, the outcome is in the result. */
export async function discoverCompany(
  company: Company,
  deps: DiscoveryDeps,
  clients: Record<DiscoveryAts, DiscoveryClient> = discoveryClients,
): Promise<{ result: DiscoveryCompanyResult; jobs: Job[] }> {
  const started = deps.now().getTime();
  const base = { companyName: company.name, ats: company.ats, token: company.token };
  try {
    const { jobs, skipped } = await clients[company.ats].listJobs(company, deps);
    return {
      jobs,
      result: {
        ...base,
        ok: true,
        jobCount: jobs.length,
        skippedCount: skipped,
        durationMs: Math.max(0, deps.now().getTime() - started),
        error: null,
      },
    };
  } catch (error) {
    return {
      jobs: [],
      result: {
        ...base,
        ok: false,
        jobCount: 0,
        skippedCount: 0,
        durationMs: Math.max(0, deps.now().getTime() - started),
        error: classify(error),
      },
    };
  }
}

/**
 * Discovers every enabled company's postings, at most 4 boards at a time. One broken board never
 * fails the run: each company's outcome is recorded in `run.companies`.
 */
export async function discoverAll(
  companies: readonly Company[],
  deps: DiscoveryDeps,
  options: DiscoverAllOptions = {},
): Promise<DiscoverAllResult> {
  const clients = { ...discoveryClients, ...options.clients };
  const startedAt = deps.now().toISOString();
  const enabled = companies.filter((company) => company.enabled);
  const outcomes = await mapWithConcurrency(
    enabled,
    options.concurrency ?? DISCOVERY_CONCURRENCY,
    async (company) => {
      const outcome = await discoverCompany(company, deps, clients);
      if (options.onCompany === undefined) return outcome;
      await options.onCompany(outcome.result, outcome.jobs);
      return { result: outcome.result, jobs: [] };
    },
  );
  const results = outcomes.map((outcome) => outcome.result);
  return {
    jobs: outcomes.flatMap((outcome) => outcome.jobs),
    run: {
      startedAt,
      finishedAt: deps.now().toISOString(),
      companies: results,
      totalJobs: results.reduce((sum, result) => sum + result.jobCount, 0),
      failedCompanies: results.filter((result) => !result.ok).length,
    },
  };
}
