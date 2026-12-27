import {
  CLOSED_AFTER_MISSES,
  canTransition,
  newApplication,
  transition,
  type Company,
  type DiscoveryCompanyResult,
  type DiscoveryRunRecord,
  type DiscoveryRunResult,
  type Job,
  type JobId,
} from "@job-agent/core";
import type { JobSummary, Store } from "@job-agent/store";
import { mapWithConcurrency } from "../concurrency.ts";
import { silentLogger, type StageLogger } from "../log.ts";
import { savePosting } from "./posting.ts";

/**
 * `discoverAll` (packages/ats); injected so the stage is testable without a network. Given
 * `onCompany`, it hands each company's jobs over as the board finishes and returns no jobs, so a
 * full run never holds every posting at once; jobs it does return are reconciled afterwards.
 */
export type DiscoverFn = (
  companies: readonly Company[],
  onCompany?: (result: DiscoveryCompanyResult, jobs: Job[]) => Promise<void>,
) => Promise<{ run: DiscoveryRunResult; jobs: Job[] }>;

export interface DiscoverStageDeps {
  store: Store;
  discover: DiscoverFn;
  /** Hands job ids to the evaluate queue. The adapter batches them (SQS takes 10 per request). */
  enqueue: (jobIds: readonly JobId[]) => Promise<void>;
  now: () => Date;
  log?: StageLogger;
  /** At most this many ids per run, most recently posted first (new ones and backlog together). */
  enqueueCap?: number;
  /**
   * Hands `tailoring` applications that have waited longer than `tailorStaleHours` back to the
   * tailor queue: a tailor message consumed without a state change (budget exhausted) is
   * retried this way (docs/pipeline.md#4-tailor).
   */
  enqueueTailor?: (jobIds: readonly JobId[]) => Promise<void>;
  tailorStaleHours?: number;
  /** How many store writes to run at once. */
  concurrency?: number;
}

export type DiscoverStageResult =
  | { status: "paused" }
  | { status: "ran"; run: DiscoveryRunRecord; enqueued: JobId[]; retailored: JobId[] };

/**
 * Enough to work through a first run of a large board within a day (4 runs), while the budget
 * guard in evaluate limits what is scored. The rest waits as `discovered` for the next run.
 */
export const DEFAULT_ENQUEUE_CAP = 2000;

/** A known posting's `lastSeenAt` is rewritten at most this often when nothing else changed. */
export const SEEN_REFRESH_HOURS = 24;

/** A `tailoring` application untouched for this long is assumed dropped (budget) and re-enqueued. */
export const TAILOR_STALE_HOURS = 2;

/** `tailoring` applications whose last change is older than the cutoff. */
export async function staleTailoring(store: Store, cutoff: Date): Promise<JobId[]> {
  const ids: JobId[] = [];
  let cursor: string | null = null;
  do {
    const page = await store.applications.listByStatus("tailoring", { cursor, limit: 1000 });
    for (const app of page.items) if (app.updatedAt < cutoff.toISOString()) ids.push(app.jobId);
    cursor = page.cursor;
  } while (cursor !== null);
  return ids;
}

const CLOSE_REASON = "posting_disappeared";

/** Whether a known posting's item needs a write this run (D-021: rewrite only when something changed). */
export function needsRefresh(stored: JobSummary, job: Job, now: Date): boolean {
  if (stored.missedRuns > 0 || stored.contentHash !== job.contentHash) return true;
  return now.getTime() - Date.parse(stored.lastSeenAt) >= SEEN_REFRESH_HOURS * 60 * 60 * 1000;
}

interface CompanyOutcome {
  newIds: JobId[];
  updated: number;
  closed: number;
}

async function reconcileCompany(
  result: DiscoveryCompanyResult,
  jobs: readonly Job[],
  deps: Required<Pick<DiscoverStageDeps, "store" | "now" | "log" | "concurrency">>,
): Promise<CompanyOutcome> {
  const { store, log } = deps;
  const now = deps.now();
  const at = now.toISOString();
  const stored = new Map(
    (await store.jobs.listByCompany(result.ats, result.token)).map((s) => [s.id, s]),
  );
  const outcome: CompanyOutcome = { newIds: [], updated: 0, closed: 0 };

  await mapWithConcurrency(jobs, deps.concurrency, async (job) => {
    const known = stored.get(job.id);
    if (known === undefined) {
      // Posting and application first, the job record last: the record is what makes a posting
      // "known", so a crash in between leaves nothing an orphan and the next run finishes the job.
      await savePosting(store, job);
      await store.applications.create(newApplication(job.id, at));
      const created = await store.jobs.create(job);
      if (created) {
        outcome.newIds.push(job.id);
        return;
      }
      // Created by a concurrent run between the listing and now: treat as known.
      await store.jobs.markSeen(job.id, { lastSeenAt: at, contentHash: job.contentHash });
      outcome.updated += 1;
      return;
    }
    if (!needsRefresh(known, job, now)) return;
    if (known.contentHash !== job.contentHash) await savePosting(store, job);
    await store.jobs.markSeen(job.id, { lastSeenAt: at, contentHash: job.contentHash });
    outcome.updated += 1;
  });

  // Closed detection: a stored posting the board no longer lists. Stop counting once the
  // threshold is reached so closed jobs don't cost a write every run.
  const seen = new Set(jobs.map((job) => job.id));
  const missing = [...stored.values()].filter(
    (s) => !seen.has(s.id) && s.missedRuns < CLOSED_AFTER_MISSES,
  );
  await mapWithConcurrency(missing, deps.concurrency, async (summary) => {
    const misses = await store.jobs.recordMiss(summary.id);
    if (misses < CLOSED_AFTER_MISSES) return;
    const app = await store.applications.get(summary.id);
    if (app === null || !canTransition(app.status, "closed")) {
      log.info("posting disappeared but the application stays", {
        jobId: summary.id,
        status: app?.status ?? null,
      });
      return;
    }
    const closed = transition(app, "closed", { at, actor: "system", reason: CLOSE_REASON });
    if (await store.applications.save(closed, app.status)) {
      outcome.closed += 1;
      log.info("closed: posting disappeared", { jobId: summary.id, from: app.status });
    }
  });

  return outcome;
}

/** Ids of every `discovered` application, excluding `exclude`. */
async function discoveredBacklog(store: Store, exclude: ReadonlySet<JobId>): Promise<JobId[]> {
  const ids: JobId[] = [];
  let cursor: string | null = null;
  do {
    const page = await store.applications.listByStatus("discovered", { cursor, limit: 1000 });
    for (const app of page.items) if (!exclude.has(app.jobId)) ids.push(app.jobId);
    cursor = page.cursor;
  } while (cursor !== null);
  return ids;
}

/**
 * Most recently posted first, so the daily budget goes to fresh postings. Ids without a date go
 * last (a backlog job whose board failed this run, say); ties keep their order.
 */
export function newestPostedFirst(
  jobIds: readonly JobId[],
  postedAt: ReadonlyMap<JobId, string>,
): JobId[] {
  const time = (id: JobId) => Date.parse(postedAt.get(id) ?? "") || 0;
  return [...jobIds].sort((a, b) => time(b) - time(a));
}

/**
 * The discover stage (docs/pipeline.md#2-discover): poll every board, create what's new, refresh
 * what's known, close what disappeared twice in a row, then enqueue the new ids plus the
 * `discovered` backlog (up to the cap) and record the run. Safe to repeat: creates are conditional.
 */
export async function runDiscover(
  companies: readonly Company[],
  deps: DiscoverStageDeps,
): Promise<DiscoverStageResult> {
  const log = deps.log ?? silentLogger;
  const flags = await deps.store.flags.get();
  if (!flags.pipelineEnabled) {
    log.warn("pipeline paused: discover skipped");
    return { status: "paused" };
  }

  const totals = { newIds: [] as JobId[], updated: 0, closed: 0 };
  const settings = {
    store: deps.store,
    now: deps.now,
    log,
    concurrency: deps.concurrency ?? 8,
  };
  const companyKey = (result: DiscoveryCompanyResult) =>
    `${result.ats}:${result.token.toLowerCase()}`;
  const reconciled = new Set<string>();
  const postedAt = new Map<JobId, string>();
  const reconcile = async (result: DiscoveryCompanyResult, jobs: readonly Job[]) => {
    // A failed board never closes anything (docs/ats.md#closed-postings).
    if (!result.ok) return;
    reconciled.add(companyKey(result));
    const outcome = await reconcileCompany(result, jobs, settings);
    const isNew = new Set(outcome.newIds);
    for (const job of jobs) {
      // A new posting without a date was found just now, so it counts as posted now.
      const date = job.postedAt ?? (isNew.has(job.id) ? deps.now().toISOString() : null);
      if (date !== null) postedAt.set(job.id, date);
    }
    totals.newIds.push(...outcome.newIds);
    totals.updated += outcome.updated;
    totals.closed += outcome.closed;
    log.info("company reconciled", {
      ats: result.ats,
      token: result.token,
      jobs: result.jobCount,
      new: outcome.newIds.length,
      updated: outcome.updated,
      closed: outcome.closed,
    });
  };

  // Each board is reconciled as it arrives, so its postings can be released straight after.
  const { run, jobs } = await deps.discover(companies, reconcile);
  // A discover function that returns its jobs instead: reconcile whatever was not handed over.
  const byCompany = new Map<string, Job[]>();
  for (const job of jobs) {
    const key = `${job.ats}:${job.companyToken.toLowerCase()}`;
    const list = byCompany.get(key);
    if (list === undefined) byCompany.set(key, [job]);
    else list.push(job);
  }
  for (const result of run.companies) {
    if (reconciled.has(companyKey(result))) continue;
    await reconcile(result, byCompany.get(companyKey(result)) ?? []);
  }

  const cap = deps.enqueueCap ?? DEFAULT_ENQUEUE_CAP;
  const backlog = await discoveredBacklog(deps.store, new Set(totals.newIds));
  const toEnqueue = newestPostedFirst([...totals.newIds, ...backlog], postedAt).slice(0, cap);
  if (toEnqueue.length > 0) await deps.enqueue(toEnqueue);

  let retailored: JobId[] = [];
  if (deps.enqueueTailor !== undefined) {
    const hours = deps.tailorStaleHours ?? TAILOR_STALE_HOURS;
    retailored = await staleTailoring(
      deps.store,
      new Date(deps.now().getTime() - hours * 60 * 60 * 1000),
    );
    if (retailored.length > 0) {
      await deps.enqueueTailor(retailored);
      log.info("re-enqueued stale tailoring applications", { count: retailored.length });
    }
  }

  const record: DiscoveryRunRecord = {
    ...run,
    newCount: totals.newIds.length,
    updatedCount: totals.updated,
    closedCount: totals.closed,
    enqueuedCount: toEnqueue.length,
    pendingCount: totals.newIds.length + backlog.length - toEnqueue.length,
  };
  await deps.store.runs.put(record);
  log.info("discover run recorded", {
    startedAt: record.startedAt,
    totalJobs: record.totalJobs,
    failedCompanies: record.failedCompanies,
    new: record.newCount,
    updated: record.updatedCount,
    closed: record.closedCount,
    enqueued: record.enqueuedCount,
    pending: record.pendingCount,
  });
  return { status: "ran", run: record, enqueued: toEnqueue, retailored };
}
