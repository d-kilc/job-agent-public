import type { EmploymentType, FilterResult, Job } from "@job-agent/core";

/** Employment types rejected before scoring. `unknown`, `full_time` and `part_time` pass. */
export const REJECTED_EMPLOYMENT_TYPES: readonly EmploymentType[] = [
  "internship",
  "temporary",
  "contract",
];

/** Employment type: rejects internships, temporary and contract roles (docs/pipeline.md). */
export function employmentType(job: Job): FilterResult {
  return REJECTED_EMPLOYMENT_TYPES.includes(job.employmentType)
    ? {
        rule: "employment_type",
        passed: false,
        reason: `${job.employmentType.replace("_", " ")} role`,
      }
    : { rule: "employment_type", passed: true, reason: null };
}
