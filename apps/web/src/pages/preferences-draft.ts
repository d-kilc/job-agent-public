import { SearchPreferences, type Seniority } from "@job-agent/core";

export const REMOTE_OPTIONS = ["only", "preferred", "accepted", "no"] as const;

/** Text fields hold one entry per line; the form keeps strings until save, then parses with the schema. */
export interface Draft {
  titles: string;
  excludeTitleKeywords: string;
  seniority: Seniority[];
  remote: (typeof REMOTE_OPTIONS)[number];
  remoteRegions: string;
  cities: string;
  minBaseSalary: string;
  currency: string;
  authorizedCountries: string;
  requiresSponsorship: boolean;
  minScoreToTailor: string;
  guidance: string;
  dailyLlmBudgetUsd: string;
  mode: "review_all" | "auto_submit";
  autoSubmitMinScore: string;
  dailySubmissionCap: string;
  perCompanyCapPer30Days: string;
}

const lines = (values: string[]) => values.join("\n");
const splitLines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
const num = (text: string): unknown => (text.trim() === "" ? undefined : Number(text));

export function toDraft(preferences: SearchPreferences): Draft {
  return {
    titles: lines(preferences.roles.titles),
    excludeTitleKeywords: lines(preferences.roles.excludeTitleKeywords),
    seniority: preferences.roles.seniority,
    remote: preferences.locations.remote,
    remoteRegions: lines(preferences.locations.remoteRegions),
    cities: lines(preferences.locations.cities),
    minBaseSalary: preferences.compensation.minBaseSalary?.toString() ?? "",
    currency: preferences.compensation.currency,
    authorizedCountries: lines(preferences.workAuthorization.authorizedCountries),
    requiresSponsorship: preferences.workAuthorization.requiresSponsorship,
    minScoreToTailor: String(preferences.scoring.minScoreToTailor),
    guidance: lines(preferences.scoring.guidance),
    dailyLlmBudgetUsd: String(preferences.spend.dailyLlmBudgetUsd),
    mode: preferences.autonomy.mode,
    autoSubmitMinScore: String(preferences.autonomy.autoSubmitMinScore),
    dailySubmissionCap: String(preferences.autonomy.dailySubmissionCap),
    perCompanyCapPer30Days: String(preferences.autonomy.perCompanyCapPer30Days),
  };
}

/** The draft as the schema sees it; invalid input yields readable zod issues, never a bad write. */
export function fromDraft(draft: Draft) {
  return SearchPreferences.safeParse({
    version: 1,
    roles: {
      titles: splitLines(draft.titles),
      excludeTitleKeywords: splitLines(draft.excludeTitleKeywords),
      seniority: draft.seniority,
    },
    locations: {
      remote: draft.remote,
      remoteRegions: splitLines(draft.remoteRegions),
      cities: splitLines(draft.cities),
    },
    compensation: {
      minBaseSalary: num(draft.minBaseSalary),
      currency: draft.currency.trim().toUpperCase(),
    },
    workAuthorization: {
      authorizedCountries: splitLines(draft.authorizedCountries),
      requiresSponsorship: draft.requiresSponsorship,
    },
    scoring: {
      minScoreToTailor: num(draft.minScoreToTailor),
      guidance: splitLines(draft.guidance),
    },
    spend: { dailyLlmBudgetUsd: num(draft.dailyLlmBudgetUsd) },
    autonomy: {
      mode: draft.mode,
      autoSubmitMinScore: num(draft.autoSubmitMinScore),
      dailySubmissionCap: num(draft.dailySubmissionCap),
      perCompanyCapPer30Days: num(draft.perCompanyCapPer30Days),
    },
  });
}
