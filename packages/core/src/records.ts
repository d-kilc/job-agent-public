import { z } from "zod";
import { DiscoveryRunResult } from "./discovery.ts";
import { Job, JobId } from "./job.ts";
import { IsoDateTime } from "./primitives.ts";

/** Calendar day in UTC, e.g. "2026-12-15": the key of daily counters. */
export const IsoDate = z.iso.date();
export type IsoDate = z.infer<typeof IsoDate>;

export function isoDay(at: Date): IsoDate {
  return at.toISOString().slice(0, 10);
}

/**
 * Global switches (docs/data-model.md). Read on every stage invocation and every runner claim.
 * Submissions start off: the owner turns them on once the runner has earned trust (M7).
 */
export const Flags = z.object({
  pipelineEnabled: z.boolean(),
  submissionsEnabled: z.boolean(),
  updatedAt: IsoDateTime.nullable(),
});
export type Flags = z.infer<typeof Flags>;

export const DEFAULT_FLAGS: Flags = {
  pipelineEnabled: true,
  submissionsEnabled: false,
  updatedAt: null,
};

/**
 * A posting as stored in the table: the `Job` without its descriptions (the full `Job` is the
 * `posting.json` object in S3; keeping the item small keeps per-run refresh writes cheap, D-021)
 * plus how many consecutive runs its board failed to list it.
 */
export const JobRecord = Job.omit({ descriptionText: true, descriptionHtml: true }).extend({
  /** Reset to 0 whenever the board lists the job; at `CLOSED_AFTER_MISSES` the application closes. */
  missedRuns: z.number().int().nonnegative(),
});
export type JobRecord = z.infer<typeof JobRecord>;

export function toJobRecord(job: Job, missedRuns = 0): JobRecord {
  const { descriptionText: _text, descriptionHtml: _html, ...rest } = job;
  return { ...rest, missedRuns };
}

/** A job missing from two consecutive successful runs is closed (docs/ats.md#closed-postings). */
export const CLOSED_AFTER_MISSES = 2;

/** What the discover stage did with the postings a run returned, stored as the `DiscoveryRun` item. */
export const DiscoveryRunRecord = DiscoveryRunResult.extend({
  /** Postings seen for the first time: job and application created. */
  newCount: z.number().int().nonnegative(),
  /** Known postings whose `lastSeenAt` (and maybe `contentHash`) was refreshed. */
  updatedCount: z.number().int().nonnegative(),
  /** Applications moved to `closed` because their posting disappeared. */
  closedCount: z.number().int().nonnegative(),
  /** Job ids handed to the evaluate queue (new ones and the `discovered` backlog, most recently posted first). */
  enqueuedCount: z.number().int().nonnegative(),
  /** `discovered` applications left for a later run because of the per-run enqueue cap. */
  pendingCount: z.number().int().nonnegative(),
});
export type DiscoveryRunRecord = z.infer<typeof DiscoveryRunRecord>;

/** One UTC day's submission count (`COUNTER#<day>` / `SUBMISSIONS`); the claim transaction adds to it under the cap. */
export const SubmissionCounter = z.object({
  count: z.number().int().nonnegative(),
});
export type SubmissionCounter = z.infer<typeof SubmissionCounter>;

/** One submission to a company (`COMPANYSUB#<ats>:<token>` / `<submittedAt>#<jobId>`), for the 30-day cap. */
export const CompanySubmission = z.object({
  jobId: JobId,
  submittedAt: IsoDateTime,
});
export type CompanySubmission = z.infer<typeof CompanySubmission>;

/** One UTC day's LLM spend, kept as an atomic counter so concurrent stages add to it safely. */
export const LlmSpendDay = z.object({
  day: IsoDate,
  costUsd: z.number().nonnegative(),
  calls: z.number().int().nonnegative(),
});
export type LlmSpendDay = z.infer<typeof LlmSpendDay>;
