/**
 * Normalisation helpers shared by the ATS clients: locations, workplace and employment types,
 * compensation, timestamps. Pure functions; every ATS-specific mapping lives in its own folder.
 */
import type { Compensation, EmploymentType, WorkplaceType } from "@job-agent/core";

/** Trims a string and returns null when nothing is left (or there was no string). */
export function nonEmpty(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/** Splits a free-text location field on the separators boards use ("A | B", "A; B") and de-duplicates. */
export function splitLocations(...values: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    for (const part of (value ?? "").split(/\s*[|;]\s*/)) {
      const trimmed = part.replace(/\s+/g, " ").trim();
      const key = trimmed.toLowerCase();
      if (trimmed === "" || seen.has(key)) continue;
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Infers the workplace type from text such as location names and titles. Hybrid wins over remote
 * ("Hybrid - Remote/Chicago" is hybrid), remote over on-site, and anything else is unknown.
 */
export function inferWorkplaceType(...texts: (string | null | undefined)[]): WorkplaceType {
  const text = texts
    .filter((t): t is string => typeof t === "string")
    .join(" ")
    .toLowerCase();
  if (/\bhybrid\b/.test(text)) return "hybrid";
  if (/\b(remote|work from home|wfh|distributed)\b/.test(text)) return "remote";
  if (/\b(on-?site|in[- ]office|in[- ]person)\b/.test(text)) return "onsite";
  return "unknown";
}

/** Maps an ATS employment or commitment label ("Full-time", "FullTime", "Intern") to our enum. */
export function mapEmploymentType(raw: string | null | undefined): EmploymentType {
  const text = (raw ?? "").toLowerCase().replace(/[\s_-]+/g, "");
  if (text === "") return "unknown";
  if (text.includes("intern")) return "internship";
  if (text.includes("temp")) return "temporary";
  if (text.includes("contract") || text.includes("freelance")) return "contract";
  if (text.includes("parttime")) return "part_time";
  if (text.includes("fulltime") || text === "permanent" || text === "regular") return "full_time";
  return "unknown";
}

/** `new Date(value).toISOString()` when the value parses, else null. Accepts ISO strings and epoch milliseconds. */
export function toIsoDateTime(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const CURRENCY_PREFIXES: Record<string, string> = {
  $: "USD",
  US$: "USD",
  USD: "USD",
  C$: "CAD",
  CA$: "CAD",
  CAD: "CAD",
  A$: "AUD",
  AUD: "AUD",
  "€": "EUR",
  EUR: "EUR",
  "£": "GBP",
  GBP: "GBP",
};

const AMOUNT = String.raw`(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*([kK])?`;
const PREFIX = String.raw`(US\$|CA\$|C\$|A\$|USD|CAD|AUD|EUR|GBP|\$|€|£)`;
const RANGE = new RegExp(
  String.raw`${PREFIX}\s?${AMOUNT}\s*(?:-|–|—|to)\s*(?:${PREFIX}\s?)?${AMOUNT}`,
  "u",
);

function amount(digits: string, k: string | undefined): number {
  const n = Number(digits.replace(/,/g, ""));
  return k ? n * 1000 : n;
}

/**
 * Finds the first pay range in free text ("$120,000 – $150,000", "$120K-$150K USD per year",
 * "$45 - $60 per hour") and returns it when it parses cleanly: both ends present, min ≤ max,
 * plausible for the interval. Otherwise null, and scoring reads pay from the description instead.
 */
export function parseCompensationText(text: string | null | undefined): Compensation | null {
  if (!text) return null;
  const match = RANGE.exec(text);
  if (!match) return null;
  const [raw, prefix1, min1, k1, prefix2, min2, k2] = match;
  if (!prefix1 || !min1 || !min2) return null;
  const min = amount(min1, k1);
  const max = amount(min2, k2);
  if (!(min > 0) || !(max >= min)) return null;
  const currency = CURRENCY_PREFIXES[prefix1] ?? CURRENCY_PREFIXES[prefix2 ?? ""] ?? null;
  const tail = text.slice(match.index + raw.length, match.index + raw.length + 60).toLowerCase();
  const interval: Compensation["interval"] = /\b(hour|hourly|hr)\b/.test(tail)
    ? "hour"
    : /\bmonth/.test(tail)
      ? "month"
      : "year";
  // Sanity bounds: yearly pay between 10k and 5M; hourly between 7 and 1000.
  if (interval === "year" && (min < 10_000 || max > 5_000_000)) return null;
  if (interval === "hour" && (min < 7 || max > 1000)) return null;
  return { min, max, currency, interval, raw: raw.trim() };
}

/** Builds a Compensation from structured ATS numbers, or null when neither end is known. */
export function structuredCompensation(input: {
  min: number | null | undefined;
  max: number | null | undefined;
  currency: string | null | undefined;
  interval: Compensation["interval"] | null;
  raw?: string | null;
}): Compensation | null {
  const min = typeof input.min === "number" && input.min >= 0 ? input.min : null;
  const max = typeof input.max === "number" && input.max >= 0 ? input.max : null;
  if (min === null && max === null) return null;
  const currency =
    typeof input.currency === "string" && /^[A-Za-z]{3}$/.test(input.currency)
      ? input.currency.toUpperCase()
      : null;
  return { min, max, currency, interval: input.interval, raw: input.raw ?? null };
}
