import { z } from "zod";
import { DiscoveryAts } from "./ats.ts";
import { IsoDateTime } from "./primitives.ts";

/** Why a company's board could not be read in a run. */
export const DiscoveryErrorKind = z.enum([
  /** 404: wrong token or the board was removed. Not retried. */
  "not_found",
  /** Any other HTTP failure after retries (429, 5xx, other 4xx). */
  "http",
  /** Timeout or network failure after retries. */
  "network",
  /** The payload didn't match the ATS schema. */
  "schema",
  /** Anything else (a bug). */
  "unknown",
]);
export type DiscoveryErrorKind = z.infer<typeof DiscoveryErrorKind>;

/** The outcome for one company in a discovery run. Never carries job content, only counts. */
export const DiscoveryCompanyResult = z.object({
  companyName: z.string(),
  ats: DiscoveryAts,
  token: z.string(),
  ok: z.boolean(),
  /** Jobs the board returned that passed normalisation (unlisted Ashby jobs are excluded). */
  jobCount: z.number().int().nonnegative(),
  /** Raw postings skipped because they failed the schema or normalisation; the run still counts as ok. */
  skippedCount: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  error: z
    .object({
      kind: DiscoveryErrorKind,
      message: z.string(),
      status: z.number().int().optional(),
    })
    .nullable(),
});
export type DiscoveryCompanyResult = z.infer<typeof DiscoveryCompanyResult>;

/** Stats for one discovery run: what the M4 `DiscoveryRun` item stores. */
export const DiscoveryRunResult = z.object({
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime,
  companies: z.array(DiscoveryCompanyResult),
  totalJobs: z.number().int().nonnegative(),
  failedCompanies: z.number().int().nonnegative(),
});
export type DiscoveryRunResult = z.infer<typeof DiscoveryRunResult>;
