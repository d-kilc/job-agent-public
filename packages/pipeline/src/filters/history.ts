import type { FilterResult, Job, SearchPreferences } from "@job-agent/core";
import { normalizeTitle } from "../text.ts";

/** Reposts of a posting handled within this window are rejected. */
export const REPOST_WINDOW_DAYS = 60;
export const COMPANY_CAP_WINDOW_DAYS = 30;

/** A posting we already submitted to or skipped, as the store will report it (M4). */
export interface HandledPosting {
  companyToken: string;
  title: string;
  status: "submitted" | "skipped";
  /** ISO timestamp of the submission or skip. */
  handledAt: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Already handled: rejects a repost (same company and normalised title) handled in the last 60 days. */
export function alreadyHandled(
  job: Job,
  handled: readonly HandledPosting[],
  now: Date,
): FilterResult {
  const key = normalizeTitle(job.title);
  const cutoff = now.getTime() - REPOST_WINDOW_DAYS * DAY_MS;
  const previous = handled.find(
    (h) =>
      h.companyToken.toLowerCase() === job.companyToken.toLowerCase() &&
      normalizeTitle(h.title) === key &&
      Date.parse(h.handledAt) >= cutoff,
  );
  return previous === undefined
    ? { rule: "already_handled", passed: true, reason: null }
    : {
        rule: "already_handled",
        passed: false,
        reason: `${previous.status} a matching posting at this company on ${previous.handledAt.slice(0, 10)}`,
      };
}

/** Company cap: rejects when this company's 30-day submission allowance is used up. */
export function companyCap(
  job: Job,
  preferences: SearchPreferences,
  submissionsLast30Days: number,
): FilterResult {
  const cap = preferences.autonomy.perCompanyCapPer30Days;
  return submissionsLast30Days >= cap
    ? {
        rule: "company_cap",
        passed: false,
        reason: `${submissionsLast30Days} of ${cap} submissions to ${job.companyName} used in the last ${COMPANY_CAP_WINDOW_DAYS} days`,
      }
    : { rule: "company_cap", passed: true, reason: null };
}
