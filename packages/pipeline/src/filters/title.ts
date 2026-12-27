import type { FilterResult, Job, SearchPreferences } from "@job-agent/core";
import { findPhrase } from "../text.ts";

/** Title include: the title must contain at least one `roles.titles` phrase as whole words. */
export function titleInclude(job: Job, preferences: SearchPreferences): FilterResult {
  const match = findPhrase(job.title, preferences.roles.titles);
  return match === undefined
    ? {
        rule: "title_include",
        passed: false,
        reason: `title "${job.title}" matches none of your ${preferences.roles.titles.length} title phrases`,
      }
    : { rule: "title_include", passed: true, reason: null };
}

/**
 * "Member of Technical Staff" is the ordinary engineer title at many AI labs, not a staff level.
 * It is taken out before the exclusions are checked, so "Member of Technical Staff (Software
 * Engineer)" never reads as "staff software engineer" (punctuation is ignored when matching).
 */
const NOT_A_LEVEL = /\bmembers? of (?:the )?technical staff\b/gi;

/** Title exclude: the title must contain none of `roles.excludeTitleKeywords`. */
export function titleExclude(job: Job, preferences: SearchPreferences): FilterResult {
  const match = findPhrase(
    job.title.replace(NOT_A_LEVEL, " | "),
    preferences.roles.excludeTitleKeywords,
  );
  return match === undefined
    ? { rule: "title_exclude", passed: true, reason: null }
    : { rule: "title_exclude", passed: false, reason: `title contains "${match}"` };
}
