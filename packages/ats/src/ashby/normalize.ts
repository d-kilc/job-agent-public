import type { Company, Compensation, Job, WorkplaceType } from "@job-agent/core";
import { htmlToText, sanitizeHtml } from "../html.ts";
import { buildJob } from "../normalize/job.ts";
import {
  inferWorkplaceType,
  mapEmploymentType,
  nonEmpty,
  splitLocations,
  structuredCompensation,
  toIsoDateTime,
} from "../normalize/shared.ts";
import type { AshbyJob } from "./schema.ts";

const ASHBY_INTERVALS: Record<string, Compensation["interval"]> = {
  "1 YEAR": "year",
  "1 MONTH": "month",
  "1 HOUR": "hour",
};

const ASHBY_WORKPLACE: Record<string, WorkplaceType> = {
  Remote: "remote",
  Hybrid: "hybrid",
  OnSite: "onsite",
};

function ashbyWorkplace(raw: AshbyJob): WorkplaceType {
  const mapped = ASHBY_WORKPLACE[raw.workplaceType ?? ""];
  if (mapped) return mapped;
  return raw.isRemote === true ? "remote" : inferWorkplaceType(raw.location, raw.title);
}

/** The salary component of the compensation summary; equity and commission rows are ignored. */
function ashbyCompensation(raw: AshbyJob): Compensation | null {
  const components = raw.compensation?.summaryComponents ?? [];
  const salary = components.find((c) => c.compensationType === "Salary");
  if (!salary) return null;
  return structuredCompensation({
    min: salary.minValue,
    max: salary.maxValue,
    currency: salary.currencyCode,
    interval: ASHBY_INTERVALS[salary.interval ?? ""] ?? null,
    raw: raw.compensation?.compensationTierSummary ?? null,
  });
}

/** Maps one Ashby posting to a `Job`, or null when it's unlisted (docs/ats.md says skip those). */
export function normalizeAshbyJob(raw: AshbyJob, company: Company, now: Date): Job | null {
  if (!raw.isListed) return null;
  const html = sanitizeHtml(raw.descriptionHtml ?? "");
  const descriptionText = nonEmpty(raw.descriptionPlain) ?? htmlToText(html);
  const locations = splitLocations(
    raw.location,
    ...(raw.secondaryLocations ?? []).map((entry) => entry.location),
  );
  return buildJob(
    "ashby",
    company,
    {
      externalId: raw.id,
      title: raw.title.trim(),
      locations,
      workplaceType: ashbyWorkplace(raw),
      employmentType: mapEmploymentType(raw.employmentType),
      department: nonEmpty(raw.department) ?? nonEmpty(raw.team),
      postingUrl: raw.jobUrl,
      applyUrl: raw.applyUrl,
      descriptionText,
      descriptionHtml: html,
      compensation: ashbyCompensation(raw),
      postedAt: toIsoDateTime(raw.publishedAt),
    },
    now,
  );
}
