import { z } from "zod";

/** Lowercase kebab-case identifier that stays stable across edits, e.g. "acme-checkout-rewrite". */
export const Slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "must be lowercase kebab-case");

/** Calendar month, e.g. "2021-04". */
export const YearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "must be YYYY-MM");

/** ISO-8601 timestamp with offset, e.g. "2026-12-15T09:30:00Z". */
export const IsoDateTime = z.iso.datetime({ offset: true });
