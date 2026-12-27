import type { Company } from "@job-agent/core";
import { extracted, listBoard } from "../board.ts";
import type { DiscoveryClient, DiscoveryDeps, ListJobsResult } from "../types.ts";
import { normalizeLeverPosting } from "./normalize.ts";
import { LeverPosting, LeverPostingsResponse } from "./schema.ts";

export function leverPostingsUrl(company: Company): string {
  const host = company.region === "eu" ? "api.eu.lever.co" : "api.lever.co";
  return `https://${host}/v0/postings/${encodeURIComponent(company.token)}?mode=json`;
}

/** Lever Postings API: a bare array of postings; large sites come back in one response. */
export const leverClient: DiscoveryClient = {
  listJobs(company: Company, deps: DiscoveryDeps): Promise<ListJobsResult> {
    return listBoard({
      url: leverPostingsUrl(company),
      company,
      deps,
      extract: (payload) => extracted(LeverPostingsResponse.safeParse(payload), (d) => d),
      jobSchema: LeverPosting,
      normalize: normalizeLeverPosting,
    });
  },
};
