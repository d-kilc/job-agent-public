import { z } from "zod";
import { DiscoveryAts } from "./ats.ts";
import { IsoDateTime } from "./primitives.ts";

export const WorkplaceType = z.enum(["remote", "hybrid", "onsite", "unknown"]);
export type WorkplaceType = z.infer<typeof WorkplaceType>;

export const EmploymentType = z.enum([
  "full_time",
  "part_time",
  "contract",
  "internship",
  "temporary",
  "unknown",
]);
export type EmploymentType = z.infer<typeof EmploymentType>;

export const Compensation = z.object({
  min: z.number().nonnegative().nullable(),
  max: z.number().nonnegative().nullable(),
  /** ISO 4217 code, e.g. "USD". */
  currency: z.string().length(3).nullable(),
  interval: z.enum(["year", "month", "hour"]).nullable(),
  /** The original text, kept for display and auditing. */
  raw: z.string().nullable(),
});
export type Compensation = z.infer<typeof Compensation>;

const JOB_ID_PATTERN = new RegExp(`^(${DiscoveryAts.options.join("|")}):[a-z0-9._-]+:[^:\\s]+$`);

/** `${ats}:${companyToken}:${externalId}`, e.g. "greenhouse:acme:4012345". */
export const JobId = z.string().regex(JOB_ID_PATTERN, "must be ats:token:externalId");
export type JobId = z.infer<typeof JobId>;

export function makeJobId(ats: DiscoveryAts, companyToken: string, externalId: string): JobId {
  return JobId.parse(`${ats}:${companyToken.toLowerCase()}:${externalId}`);
}

/** The parts of a `JobId`. */
export function splitJobId(jobId: JobId): {
  ats: DiscoveryAts;
  companyToken: string;
  externalId: string;
} {
  const valid = JobId.parse(jobId);
  const first = valid.indexOf(":");
  const second = valid.indexOf(":", first + 1);
  return {
    ats: DiscoveryAts.parse(valid.slice(0, first)),
    companyToken: valid.slice(first + 1, second),
    externalId: valid.slice(second + 1),
  };
}

/** A posting normalised from any discovery ATS. Each ATS client maps its API shape onto this. */
export const Job = z.object({
  id: JobId,
  ats: DiscoveryAts,
  companyToken: z.string(),
  companyName: z.string(),
  externalId: z.string(),
  title: z.string(),
  locations: z.array(z.string()),
  workplaceType: WorkplaceType,
  employmentType: EmploymentType,
  department: z.string().nullable(),
  postingUrl: z.url(),
  applyUrl: z.url(),
  /** Plain-text description used for filtering and prompts. */
  descriptionText: z.string(),
  /** Sanitised HTML for display in the web app. Never render unsanitised ATS HTML. */
  descriptionHtml: z.string(),
  compensation: Compensation.nullable(),
  postedAt: IsoDateTime.nullable(),
  /** Hash of the fields that affect scoring; when it changes the posting was edited. */
  contentHash: z.string(),
  firstSeenAt: IsoDateTime,
  lastSeenAt: IsoDateTime,
});
export type Job = z.infer<typeof Job>;
