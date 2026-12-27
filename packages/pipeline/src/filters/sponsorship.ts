import type { FilterResult, Job, SearchPreferences } from "@job-agent/core";

/**
 * Phrases that clearly state sponsorship is not offered. Deliberately conservative: a posting that
 * merely asks about authorization is left to scoring, which reads the whole text.
 */
export const NO_SPONSORSHIP_PATTERNS: readonly RegExp[] = [
  /\b(?:cannot|can\s*not|can't|unable to|not able to|will not|won't|does not|do not|don't|doesn't)\s+(?:currently\s+|presently\s+)?(?:offer|provide|sponsor|support)\b[^.]{0,60}?\b(?:sponsorship|sponsor|visas?)\b/i,
  /\bno\s+(?:visa\s+|immigration\s+|employment\s+)?sponsorship\b/i,
  /\bsponsorship\s+(?:is\s+)?(?:not\s+available|unavailable)\b/i,
  /\bwithout\s+(?:the\s+need\s+for\s+|requiring\s+|need\s+of\s+)?(?:visa\s+|employer\s+|company\s+)?sponsorship\b/i,
  /\bnot\s+(?:eligible|available)\s+for\s+(?:visa\s+)?sponsorship\b/i,
];

/** The first matching "no sponsorship" phrase in `text`, or undefined. */
export function findNoSponsorshipPhrase(text: string): string | undefined {
  for (const pattern of NO_SPONSORSHIP_PATTERNS) {
    const match = pattern.exec(text);
    if (match) return match[0].replace(/\s+/g, " ");
  }
  return undefined;
}

/** Sponsorship: when you need it, rejects postings that clearly say it isn't offered. */
export function sponsorship(job: Job, preferences: SearchPreferences): FilterResult {
  const pass: FilterResult = { rule: "sponsorship", passed: true, reason: null };
  if (!preferences.workAuthorization.requiresSponsorship) return pass;
  const phrase = findNoSponsorshipPhrase(job.descriptionText);
  return phrase === undefined
    ? pass
    : { rule: "sponsorship", passed: false, reason: `posting says "${phrase}"` };
}
