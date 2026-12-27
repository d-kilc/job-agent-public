import type { AtsKind } from "@job-agent/core";

export interface DetectedAts {
  ats: AtsKind;
  /** Greenhouse board token, Lever site, Ashby org or Workday tenant, when the URL reveals it. */
  token: string | null;
  /** The ATS's own job id, when the URL reveals it. */
  jobId: string | null;
  region: "us" | "eu";
}

const UNKNOWN: DetectedAts = { ats: "unknown", token: null, jobId: null, region: "us" };

const GREENHOUSE_HOSTS = new Map<string, "us" | "eu">([
  ["boards.greenhouse.io", "us"],
  ["job-boards.greenhouse.io", "us"],
  ["boards.eu.greenhouse.io", "eu"],
  ["job-boards.eu.greenhouse.io", "eu"],
]);

const LEVER_HOSTS = new Map<string, "us" | "eu">([
  ["jobs.lever.co", "us"],
  ["jobs.eu.lever.co", "eu"],
]);

/**
 * Works out which ATS hosts a job URL. Handles the hosted boards, Greenhouse embeds and company
 * career pages that embed a board (the gh_jid / ashby_jid query parameters).
 */
export function detectAts(input: string): DetectedAts {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return UNKNOWN;
  }
  const host = url.hostname.toLowerCase();
  const [first = null, second = null, third = null] = url.pathname.split("/").filter(Boolean);

  const greenhouseRegion = GREENHOUSE_HOSTS.get(host);
  if (greenhouseRegion) {
    if (first === "embed") {
      return {
        ats: "greenhouse",
        token: url.searchParams.get("for"),
        jobId: url.searchParams.get("token"),
        region: greenhouseRegion,
      };
    }
    return {
      ats: "greenhouse",
      token: first,
      jobId: second === "jobs" ? third : null,
      region: greenhouseRegion,
    };
  }

  const leverRegion = LEVER_HOSTS.get(host);
  if (leverRegion) {
    return { ats: "lever", token: first, jobId: second, region: leverRegion };
  }

  if (host === "jobs.ashbyhq.com") {
    return { ats: "ashby", token: first, jobId: second, region: "us" };
  }

  if (host.endsWith(".myworkdayjobs.com") || host.endsWith(".myworkdaysite.com")) {
    return { ats: "workday", token: host.split(".")[0] ?? null, jobId: null, region: "us" };
  }

  // Company career pages that embed a hosted board.
  const greenhouseJobId = url.searchParams.get("gh_jid");
  if (greenhouseJobId) {
    return { ats: "greenhouse", token: null, jobId: greenhouseJobId, region: "us" };
  }
  const ashbyJobId = url.searchParams.get("ashby_jid");
  if (ashbyJobId) {
    return { ats: "ashby", token: null, jobId: ashbyJobId, region: "us" };
  }

  return UNKNOWN;
}
