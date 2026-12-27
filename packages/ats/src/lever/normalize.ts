import type { Company, Compensation, Job, WorkplaceType } from "@job-agent/core";
import { htmlToText, sanitizeHtml } from "../html.ts";
import { buildJob } from "../normalize/job.ts";
import {
  inferWorkplaceType,
  mapEmploymentType,
  nonEmpty,
  parseCompensationText,
  splitLocations,
  structuredCompensation,
  toIsoDateTime,
} from "../normalize/shared.ts";
import type { LeverPosting } from "./schema.ts";

const LEVER_INTERVALS: Record<string, Compensation["interval"]> = {
  "per-year-salary": "year",
  "per-month-salary": "month",
  "per-hour-wage": "hour",
};

const LEVER_WORKPLACE: Record<string, WorkplaceType> = {
  remote: "remote",
  hybrid: "hybrid",
  onsite: "onsite",
};

function leverWorkplace(raw: LeverPosting): WorkplaceType {
  return (
    LEVER_WORKPLACE[raw.workplaceType ?? ""] ??
    inferWorkplaceType(raw.categories.location, raw.text)
  );
}

function leverCompensation(raw: LeverPosting): Compensation | null {
  const range = raw.salaryRange;
  if (range) {
    const structured = structuredCompensation({
      min: range.min,
      max: range.max,
      currency: range.currency,
      interval: LEVER_INTERVALS[range.interval ?? ""] ?? null,
    });
    if (structured) return structured;
  }
  return parseCompensationText(raw.additionalPlain ?? raw.additional);
}

/** Lever splits a posting into an opening, named lists and a closing; we reassemble one document. */
function leverHtml(raw: LeverPosting): string {
  const parts = [raw.description ?? ""];
  for (const list of raw.lists ?? []) {
    parts.push(`<h3>${escapeText(list.text)}</h3><ul>${list.content}</ul>`);
  }
  parts.push(raw.additional ?? "");
  return sanitizeHtml(parts.join("\n"));
}

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Maps one Lever posting to a `Job`. */
export function normalizeLeverPosting(raw: LeverPosting, company: Company, now: Date): Job {
  const html = leverHtml(raw);
  const allLocations = raw.categories.allLocations ?? [];
  const locations = splitLocations(
    ...(allLocations.length > 0 ? allLocations : [raw.categories.location]),
  );
  return buildJob(
    "lever",
    company,
    {
      externalId: raw.id,
      title: raw.text.trim(),
      locations,
      workplaceType: leverWorkplace(raw),
      employmentType: mapEmploymentType(raw.categories.commitment),
      department: nonEmpty(raw.categories.department) ?? nonEmpty(raw.categories.team),
      postingUrl: raw.hostedUrl,
      applyUrl: raw.applyUrl,
      descriptionText: htmlToText(html),
      descriptionHtml: html,
      compensation: leverCompensation(raw),
      postedAt: toIsoDateTime(raw.createdAt),
    },
    now,
  );
}
