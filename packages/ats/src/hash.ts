import { createHash } from "node:crypto";
import type { Compensation, EmploymentType, WorkplaceType } from "@job-agent/core";

/** The fields that affect scoring. When any changes, the posting was edited and may need re-evaluating. */
export interface ContentHashInput {
  title: string;
  locations: string[];
  workplaceType: WorkplaceType;
  employmentType: EmploymentType;
  compensation: Compensation | null;
  descriptionText: string;
}

/** Deterministic sha256 (hex) over the scoring-relevant fields, independent of key order or timestamps. */
export function contentHash(input: ContentHashInput): string {
  const canonical = JSON.stringify([
    input.title,
    [...input.locations].sort(),
    input.workplaceType,
    input.employmentType,
    input.compensation === null
      ? null
      : [
          input.compensation.min,
          input.compensation.max,
          input.compensation.currency,
          input.compensation.interval,
        ],
    input.descriptionText,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}
