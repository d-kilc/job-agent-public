import { z } from "zod";

/**
 * Raw Ashby Posting API shapes (docs/ats.md#ashby, verified 2026-12-15 against live payloads).
 * `secondaryLocations` are objects, not strings; `compensation` appears with includeCompensation=true.
 */
export const AshbyCompensationComponent = z.object({
  /** "Salary", "Commission", "EquityPercentage", "Bonus", ... */
  compensationType: z.string().nullable().optional(),
  /** "1 YEAR", "1 MONTH", "1 HOUR", "NONE". */
  interval: z.string().nullable().optional(),
  currencyCode: z.string().nullable().optional(),
  minValue: z.number().nullable().optional(),
  maxValue: z.number().nullable().optional(),
});

export const AshbyCompensation = z.object({
  compensationTierSummary: z.string().nullable().optional(),
  scrapeableCompensationSalarySummary: z.string().nullable().optional(),
  summaryComponents: z.array(AshbyCompensationComponent).nullable().default([]),
});

export const AshbyJob = z.object({
  id: z.string().min(1),
  title: z.string(),
  department: z.string().nullable().optional(),
  team: z.string().nullable().optional(),
  /** "FullTime", "PartTime", "Intern", "Contract", "Temporary". */
  employmentType: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  secondaryLocations: z
    .array(z.object({ location: z.string().nullable().optional() }))
    .nullable()
    .default([]),
  /** "OnSite", "Hybrid", "Remote". */
  workplaceType: z.string().nullable().optional(),
  isRemote: z.boolean().nullable().optional(),
  /** Unlisted postings are skipped. */
  isListed: z.boolean().default(true),
  publishedAt: z.string().nullable().optional(),
  jobUrl: z.url(),
  applyUrl: z.url(),
  descriptionHtml: z.string().nullable().optional(),
  descriptionPlain: z.string().nullable().optional(),
  compensation: AshbyCompensation.nullable().optional(),
});
export type AshbyJob = z.infer<typeof AshbyJob>;

export const AshbyJobsResponse = z.object({
  apiVersion: z.string().optional(),
  jobs: z.array(z.unknown()),
});
