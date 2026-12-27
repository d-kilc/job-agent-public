import type { Company, Job, WorkplaceType } from "@job-agent/core";
import { htmlToText, sanitizeHtml, unescapeHtml } from "../html.ts";
import { buildJob } from "../normalize/job.ts";
import {
  inferWorkplaceType,
  mapEmploymentType,
  nonEmpty,
  parseCompensationText,
  splitLocations,
  toIsoDateTime,
} from "../normalize/shared.ts";
import type { GreenhouseJob } from "./schema.ts";

export function greenhouseApiHost(region: Company["region"]): string {
  return region === "eu" ? "boards-api.eu.greenhouse.io" : "boards-api.greenhouse.io";
}

function metadataValue(job: GreenhouseJob, pattern: RegExp): string | null {
  for (const entry of job.metadata ?? []) {
    if (!pattern.test(entry.name)) continue;
    if (typeof entry.value === "string" && entry.value.trim() !== "") return entry.value;
    if (Array.isArray(entry.value)) {
      const strings = entry.value.filter((v): v is string => typeof v === "string");
      if (strings.length > 0) return strings.join(", ");
    }
  }
  return null;
}

/** Custom "Location Type" / "Remote" metadata beats text inference when a company fills it in. */
function workplaceFromMetadata(job: GreenhouseJob): WorkplaceType | null {
  const value = metadataValue(job, /location type|workplace|remote|work type|work model/i);
  if (value === null) return null;
  const inferred = inferWorkplaceType(value);
  return inferred === "unknown" ? null : inferred;
}

/** Maps one Greenhouse posting to a `Job`. Throws when required fields are missing (the client counts it as skipped). */
export function normalizeGreenhouseJob(raw: GreenhouseJob, company: Company, now: Date): Job {
  const html = sanitizeHtml(unescapeHtml(raw.content));
  const descriptionText = htmlToText(html);
  const officeNames = (raw.offices ?? []).map((office) => office.name);
  const locations = splitLocations(raw.location?.name, ...officeNames);
  const workplaceType =
    workplaceFromMetadata(raw) ?? inferWorkplaceType(raw.location?.name, ...officeNames, raw.title);
  const employmentType = mapEmploymentType(
    metadataValue(raw, /employment type|job type|worker type|commitment/i),
  );
  const compensation =
    parseCompensationText(metadataValue(raw, /salary|compensation|pay range/i)) ??
    parseCompensationText(descriptionText);
  const externalId = String(raw.id);
  const host = company.region === "eu" ? "job-boards.eu.greenhouse.io" : "job-boards.greenhouse.io";

  return buildJob(
    "greenhouse",
    company,
    {
      externalId,
      title: raw.title.trim(),
      locations,
      workplaceType,
      employmentType,
      department: nonEmpty((raw.departments ?? [])[0]?.name),
      postingUrl: raw.absolute_url,
      applyUrl: `https://${host}/${company.token}/jobs/${externalId}`,
      descriptionText,
      descriptionHtml: html,
      compensation,
      postedAt: toIsoDateTime(raw.first_published) ?? toIsoDateTime(raw.updated_at),
    },
    now,
  );
}
