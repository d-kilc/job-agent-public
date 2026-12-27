import type { Company } from "@job-agent/core";
import { extracted, listBoard } from "../board.ts";
import type { DiscoveryClient, DiscoveryDeps, ListJobsResult } from "../types.ts";
import { greenhouseApiHost, normalizeGreenhouseJob } from "./normalize.ts";
import { GreenhouseJob, GreenhouseJobsResponse } from "./schema.ts";

export function greenhouseJobsUrl(company: Company): string {
  return `https://${greenhouseApiHost(company.region)}/v1/boards/${encodeURIComponent(company.token)}/jobs?content=true`;
}

/** Greenhouse Job Board API: one request returns every posting with its content. */
export const greenhouseClient: DiscoveryClient = {
  listJobs(company: Company, deps: DiscoveryDeps): Promise<ListJobsResult> {
    return listBoard({
      url: greenhouseJobsUrl(company),
      company,
      deps,
      extract: (payload) => extracted(GreenhouseJobsResponse.safeParse(payload), (d) => d.jobs),
      jobSchema: GreenhouseJob,
      normalize: normalizeGreenhouseJob,
    });
  },
};
