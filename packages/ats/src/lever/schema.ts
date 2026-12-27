import { z } from "zod";

/** Raw Lever Postings API shapes (docs/ats.md#lever, verified 2026-12-15). Only the fields we use. */
export const LeverSalaryRange = z.object({
  min: z.number().nullable().optional(),
  max: z.number().nullable().optional(),
  currency: z.string().nullable().optional(),
  /** e.g. "per-year-salary", "per-month-salary", "per-hour-wage". */
  interval: z.string().nullable().optional(),
});

export const LeverPosting = z.object({
  id: z.string().min(1),
  /** The title. */
  text: z.string(),
  categories: z
    .object({
      commitment: z.string().nullable().optional(),
      department: z.string().nullable().optional(),
      team: z.string().nullable().optional(),
      location: z.string().nullable().optional(),
      allLocations: z.array(z.string()).nullable().optional(),
    })
    .default({}),
  /** "onsite" | "hybrid" | "remote" | "unspecified". */
  workplaceType: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  /** Epoch milliseconds. */
  createdAt: z.number().nullable().optional(),
  /** Opening HTML. */
  description: z.string().nullable().optional(),
  descriptionPlain: z.string().nullable().optional(),
  lists: z
    .array(z.object({ text: z.string(), content: z.string() }))
    .nullable()
    .default([]),
  /** Closing HTML, often the pay range. */
  additional: z.string().nullable().optional(),
  additionalPlain: z.string().nullable().optional(),
  salaryRange: LeverSalaryRange.nullable().optional(),
  hostedUrl: z.url(),
  applyUrl: z.url(),
});
export type LeverPosting = z.infer<typeof LeverPosting>;

/** The list response is a bare JSON array. */
export const LeverPostingsResponse = z.array(z.unknown());
