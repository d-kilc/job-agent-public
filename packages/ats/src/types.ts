import type { Company, Job } from "@job-agent/core";
import type { HttpDeps } from "./http.ts";

export interface DiscoveryDeps extends HttpDeps {
  /** The clock: `firstSeenAt`/`lastSeenAt` on normalised jobs and run timings. */
  now: () => Date;
}

export interface ListJobsResult {
  jobs: Job[];
  /** Raw postings dropped because they failed the schema or normalisation. */
  skipped: number;
}

/** One ATS's discovery client: fetch a company's board and normalise every posting to `Job`. */
export interface DiscoveryClient {
  listJobs(company: Company, deps: DiscoveryDeps): Promise<ListJobsResult>;
}
