import type { Compensation, FilterResult, Job, SearchPreferences } from "@job-agent/core";

const HOURS_PER_YEAR = 2080;
/** A figure at or above this with no stated interval is read as a yearly salary. */
const ASSUME_YEARLY_FROM = 20_000;

/** The yearly equivalent of a posting's top-of-range pay, or null when it can't be told. */
export function annualMax(compensation: Compensation): number | null {
  if (compensation.max === null) return null;
  switch (compensation.interval) {
    case "year":
      return compensation.max;
    case "month":
      return compensation.max * 12;
    case "hour":
      return compensation.max * HOURS_PER_YEAR;
    case null:
      return compensation.max >= ASSUME_YEARLY_FROM ? compensation.max : null;
  }
}

function money(amount: number, currency: string): string {
  return `${currency} ${Math.round(amount).toLocaleString("en-US")}`;
}

/**
 * Salary floor: rejects when the posting's pay range tops out below `minBaseSalary` in the same
 * currency. Missing pay, a different currency, or an unreadable interval passes.
 */
export function salaryFloor(job: Job, preferences: SearchPreferences): FilterResult {
  const pass: FilterResult = { rule: "salary_floor", passed: true, reason: null };
  const floor = preferences.compensation.minBaseSalary;
  if (floor === undefined || job.compensation === null) return pass;
  const currency = job.compensation.currency;
  if (currency === null) return pass;
  if (currency.toUpperCase() !== preferences.compensation.currency.toUpperCase()) return pass;
  const max = annualMax(job.compensation);
  if (max === null || max >= floor) return pass;
  return {
    rule: "salary_floor",
    passed: false,
    reason: `pay tops out at ${money(max, currency)}/yr, below your ${money(floor, currency)} floor`,
  };
}
