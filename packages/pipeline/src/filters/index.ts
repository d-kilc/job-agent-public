import type { FilterOutcome, FilterResult, Job, SearchPreferences } from "@job-agent/core";
import { employmentType } from "./employment.ts";
import { alreadyHandled, companyCap, type HandledPosting } from "./history.ts";
import { location } from "./location.ts";
import { salaryFloor } from "./salary.ts";
import { sponsorship } from "./sponsorship.ts";
import { titleExclude, titleInclude } from "./title.ts";

/** What the history-based rules need from the store. Defaults to "nothing handled yet". */
export interface FilterContext {
  /** Postings submitted or skipped recently (the store supplies these from M4). */
  handled: readonly HandledPosting[];
  /** Submissions to a company (by token) in the last 30 days. */
  submissionsLast30Days: (companyToken: string) => number;
  now: Date;
}

export function emptyFilterContext(now: Date = new Date()): FilterContext {
  return { handled: [], submissionsLast30Days: () => 0, now };
}

/**
 * Runs every rule and collects all failing reasons (not just the first) so the review UI can show
 * everything that was wrong with a posting. Passing requires every rule to pass.
 */
export function runFilters(
  job: Job,
  preferences: SearchPreferences,
  context: FilterContext = emptyFilterContext(),
): FilterOutcome {
  const results: FilterResult[] = [
    titleInclude(job, preferences),
    titleExclude(job, preferences),
    location(job, preferences),
    employmentType(job),
    salaryFloor(job, preferences),
    sponsorship(job, preferences),
    alreadyHandled(job, context.handled, context.now),
    companyCap(job, preferences, context.submissionsLast30Days(job.companyToken)),
  ];
  const reasons = results.flatMap((r) => (r.reason === null ? [] : [r.reason]));
  return { passed: results.every((r) => r.passed), reasons, results };
}

export {
  alreadyHandled,
  companyCap,
  employmentType,
  location,
  salaryFloor,
  sponsorship,
  titleExclude,
  titleInclude,
};
export type { HandledPosting };
