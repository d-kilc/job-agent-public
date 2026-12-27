import { z } from "zod";

/**
 * Raw Greenhouse Job Board API shapes (docs/ats.md#greenhouse, verified 2026-12-15). Only the fields
 * we use are declared; unknown keys are ignored, so new fields never break discovery.
 */
export const GreenhouseMetadata = z.object({
  name: z.string(),
  value: z.unknown(),
  value_type: z.string().optional(),
});

export const GreenhouseJob = z.object({
  id: z.number().int(),
  title: z.string(),
  location: z.object({ name: z.string().nullable() }).nullable().optional(),
  absolute_url: z.url(),
  /** HTML-entity-escaped HTML. */
  content: z.string().default(""),
  departments: z
    .array(z.object({ name: z.string().nullable() }))
    .nullable()
    .default([]),
  offices: z
    .array(z.object({ name: z.string().nullable() }))
    .nullable()
    .default([]),
  updated_at: z.string().nullable().optional(),
  first_published: z.string().nullable().optional(),
  metadata: z.array(GreenhouseMetadata).nullable().optional(),
});
export type GreenhouseJob = z.infer<typeof GreenhouseJob>;

/** The list response. Jobs are validated one by one so a single odd posting doesn't fail the board. */
export const GreenhouseJobsResponse = z.object({
  jobs: z.array(z.unknown()),
  meta: z.object({ total: z.number().int() }).optional(),
});
