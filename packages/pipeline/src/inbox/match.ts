import { detectAts } from "@job-agent/ats";
import {
  DiscoveryAts,
  makeJobId,
  type Application,
  type ApplicationStatus,
  type InboundEmail,
  type JobId,
  type JobRecord,
  type MatchedBy,
} from "@job-agent/core";
import type { Store } from "@job-agent/store";
import { foldText } from "../text.ts";
import type { EmailHints } from "./classify.ts";

/** Statuses an email can be about: sent, being sent, or waiting for you after an unclear attempt. */
export const MATCHABLE_STATUSES: readonly ApplicationStatus[] = [
  "submitting",
  "submitted",
  "needs_attention",
  "interviewing",
];

/** How far back a company-name match looks (status changes older than this are not candidates). */
export const MATCH_WINDOW_DAYS = 120;

const COMPANY_SUFFIXES =
  /\b(?:inc|incorporated|llc|ltd|limited|corp|corporation|co|company|gmbh|plc|ag|sa|bv|technologies|labs|hq|the)\b/g;

/** "Acme, Inc." and "acme" compare equal; empty when nothing distinctive is left. */
export function normalizeCompany(name: string): string {
  return foldText(name).replace(COMPANY_SUFFIXES, " ").replace(/\s+/g, " ").trim();
}

function containsWords(haystack: string, needle: string): boolean {
  if (needle === "") return false;
  return ` ${haystack} `.includes(` ${needle} `);
}

/**
 * True when a company hint names the job's company: the same name after normalising, one
 * containing the other as whole words, or the board token.
 */
export function companyMatches(
  hint: string,
  job: Pick<JobRecord, "companyName" | "companyToken">,
): boolean {
  const h = normalizeCompany(hint);
  const name = normalizeCompany(job.companyName);
  if (h === "" || name === "") return false;
  if (h === name || containsWords(h, name) || containsWords(name, h)) return true;
  return h.replace(/\s/g, "") === job.companyToken.toLowerCase();
}

function titleMatches(text: string, job: Pick<JobRecord, "title">): boolean {
  const title = foldText(job.title);
  return title.length >= 3 && containsWords(foldText(text), title);
}

const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/g;

/** Job ids named by ATS job links in the text (Greenhouse, Lever, Ashby boards and `gh_jid`). */
export function jobIdsFromLinks(text: string): JobId[] {
  const ids = new Set<JobId>();
  for (const url of text.match(URL_PATTERN) ?? []) {
    const detected = detectAts(url);
    const ats = DiscoveryAts.safeParse(detected.ats);
    if (!ats.success || detected.token === null || detected.jobId === null) continue;
    try {
      ids.add(makeJobId(ats.data, detected.token, detected.jobId));
    } catch {
      // Not a job id shape; ignore the link.
    }
  }
  return [...ids];
}

export interface EmailMatch {
  application: Application | null;
  job: JobRecord | null;
  matchedBy: MatchedBy;
  /** Equally good candidates when the match was ambiguous (then `application` is null). */
  candidates: JobId[];
}

const NO_MATCH: EmailMatch = { application: null, job: null, matchedBy: "none", candidates: [] };

/**
 * Ties an email to one application (docs/email.md#processing-option-a): an ATS job link in the
 * text first, then the company (and title, to break ties) against recent applications that were
 * sent or are being sent. Ambiguity leaves it unmatched: a wrong match could change the wrong
 * application's status, a missing one only puts the email in the unmatched list.
 */
export async function matchEmail(
  store: Pick<Store, "applications" | "jobs">,
  email: Pick<InboundEmail, "subject" | "text" | "fromName">,
  hints: EmailHints,
  now: Date,
): Promise<EmailMatch> {
  for (const jobId of jobIdsFromLinks(email.text)) {
    const application = await store.applications.get(jobId);
    if (application !== null && MATCHABLE_STATUSES.includes(application.status)) {
      return {
        application,
        job: await store.jobs.get(jobId),
        matchedBy: "job_link",
        candidates: [],
      };
    }
  }

  const since = new Date(now.getTime() - MATCH_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const applications = (
    await Promise.all(MATCHABLE_STATUSES.map((s) => store.applications.listByStatusSince(s, since)))
  ).flat();
  if (applications.length === 0) return NO_MATCH;
  const jobs = new Map(
    (await store.jobs.getMany(applications.map((a) => a.jobId))).map((j) => [j.id, j]),
  );

  const head = `${email.subject}\n${email.fromName ?? ""}\n${email.text.slice(0, 3000)}`;
  const headText = normalizeCompany(head);
  const byCompany = applications.filter((app) => {
    const job = jobs.get(app.jobId);
    if (job === undefined) return false;
    if (hints.companyHint !== null && companyMatches(hints.companyHint, job)) return true;
    // A hint can be a recruiter's name ("Jordan"): the company named in the text still counts.
    const name = normalizeCompany(job.companyName);
    return name.length >= 3 && containsWords(headText, name);
  });
  if (byCompany.length === 0) return NO_MATCH;

  const titleText = `${hints.titleHint ?? ""}\n${head}`;
  const byTitle = byCompany.filter((app) => {
    const job = jobs.get(app.jobId);
    return job !== undefined && titleMatches(titleText, job);
  });
  const pick = (app: Application, matchedBy: MatchedBy): EmailMatch => ({
    application: app,
    job: jobs.get(app.jobId) ?? null,
    matchedBy,
    candidates: [],
  });
  if (byTitle.length === 1 && byTitle[0] !== undefined) return pick(byTitle[0], "company_title");
  if (byCompany.length === 1 && byCompany[0] !== undefined) {
    return pick(byCompany[0], byTitle.length === 1 ? "company_title" : "company");
  }
  const pool = byTitle.length > 1 ? byTitle : byCompany;
  return { ...NO_MATCH, candidates: pool.map((a) => a.jobId).sort() };
}
