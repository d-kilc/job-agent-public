import type { ApplicationStatus, Compensation, JobRecord } from "@job-agent/core";

export const STATUS_LABEL: Record<ApplicationStatus, string> = {
  discovered: "Discovered",
  filtered_out: "Filtered out",
  scored: "Scored",
  below_threshold: "Below threshold",
  tailoring: "Tailoring",
  ready_for_review: "Ready for review",
  approved: "Approved",
  submitting: "Submitting",
  submitted: "Submitted",
  needs_attention: "Needs attention",
  skipped: "Skipped",
  closed: "Closed",
  rejected: "Rejected",
  interviewing: "Interviewing",
  offer: "Offer",
  withdrawn: "Withdrawn",
};

const WORKPLACE_LABEL: Record<JobRecord["workplaceType"], string | null> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "On-site",
  unknown: null,
};

const ATS_LABEL: Record<JobRecord["ats"], string> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
};

export function atsLabel(job: Pick<JobRecord, "ats">): string {
  return ATS_LABEL[job.ats];
}

/** `full_time` → `Full time`; null when the posting didn't say. */
function employmentLabel(type: JobRecord["employmentType"]): string | null {
  if (type === "unknown") return null;
  const words = type.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The facts people scan for, in one order everywhere; what the posting left out is dropped. */
export function jobFacts(job: JobRecord, options: { brief?: boolean } = {}): string[] {
  return [
    job.companyName,
    job.locations.join(", ") || null,
    WORKPLACE_LABEL[job.workplaceType],
    options.brief === true ? null : employmentLabel(job.employmentType),
    options.brief === true ? null : formatCompensation(job.compensation),
  ].filter((fact): fact is string => fact !== null);
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function formatCompensation(compensation: Compensation | null): string | null {
  if (compensation === null) return null;
  const { min, max, currency, interval, raw } = compensation;
  if (min === null && max === null) return raw;
  const money = (n: number) =>
    currency === null
      ? n.toLocaleString()
      : n.toLocaleString(undefined, { style: "currency", currency, maximumFractionDigits: 0 });
  const range =
    min !== null && max !== null
      ? `${money(min)} – ${money(max)}`
      : money(min ?? max ?? 0) + (min === null ? " or less" : " or more");
  return interval === null ? range : `${range} per ${interval}`;
}
