import type { Company } from "@job-agent/core";
import { extracted, listBoard } from "../board.ts";
import type { DiscoveryClient, DiscoveryDeps, ListJobsResult } from "../types.ts";
import { normalizeAshbyJob } from "./normalize.ts";
import { AshbyJob, AshbyJobsResponse } from "./schema.ts";

export function ashbyJobsUrl(company: Company): string {
  return `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(company.token)}?includeCompensation=true`;
}

/** Ashby Posting API: every listed posting with compensation in one response. */
export const ashbyClient: DiscoveryClient = {
  listJobs(company: Company, deps: DiscoveryDeps): Promise<ListJobsResult> {
    return listBoard({
      url: ashbyJobsUrl(company),
      company,
      deps,
      extract: (payload) => extracted(AshbyJobsResponse.safeParse(payload), (d) => d.jobs),
      jobSchema: AshbyJob,
      normalize: normalizeAshbyJob,
    });
  },
};
