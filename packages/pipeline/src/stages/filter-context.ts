import type { Application, ApplicationStatus, Job } from "@job-agent/core";
import type { Store } from "@job-agent/store";
import {
  COMPANY_CAP_WINDOW_DAYS,
  REPOST_WINDOW_DAYS,
  type HandledPosting,
} from "../filters/history.ts";
import type { FilterContext } from "../filters/index.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Statuses an application can hold after it was submitted (its history then has a `submitted` entry). */
const AFTER_SUBMISSION: readonly ApplicationStatus[] = [
  "submitted",
  "interviewing",
  "offer",
  "rejected",
  "withdrawn",
];

/** When the application was submitted or skipped, from its history; null if neither happened. */
export function handledAt(
  app: Application,
): { status: "submitted" | "skipped"; at: string } | null {
  for (const change of app.history) {
    if (change.to === "submitted" || change.to === "skipped")
      return { status: change.to, at: change.at };
  }
  return null;
}

/**
 * What the history-based filter rules need for one job: postings submitted or skipped in the last
 * 60 days (the already-handled rule) and this company's submissions in the last 30 days (the cap).
 * The status GSI is sorted by last change, which is never earlier than the handling, so querying
 * from the window start finds every candidate; the history pins the exact time.
 */
export async function loadFilterContext(store: Store, job: Job, now: Date): Promise<FilterContext> {
  const repostSince = new Date(now.getTime() - REPOST_WINDOW_DAYS * DAY_MS).toISOString();
  const apps = (
    await Promise.all(
      [...AFTER_SUBMISSION, "skipped" as const].map((status) =>
        store.applications.listByStatusSince(status, repostSince),
      ),
    )
  ).flat();
  const handledApps = apps.flatMap((app) => {
    const handled = handledAt(app);
    return handled && handled.at >= repostSince ? [{ app, handled }] : [];
  });
  const summaries = new Map(
    (await store.jobs.summaries(handledApps.map(({ app }) => app.jobId))).map((s) => [s.id, s]),
  );
  const handled: HandledPosting[] = handledApps.flatMap(({ app, handled: h }) => {
    const summary = summaries.get(app.jobId);
    return summary
      ? [
          {
            companyToken: summary.companyToken,
            title: summary.title,
            status: h.status,
            handledAt: h.at,
          },
        ]
      : [];
  });

  const capSince = new Date(now.getTime() - COMPANY_CAP_WINDOW_DAYS * DAY_MS).toISOString();
  const companyCount = await store.counters.companySubmissionsSince(
    job.ats,
    job.companyToken,
    capSince,
  );
  const token = job.companyToken.toLowerCase();

  return {
    handled,
    submissionsLast30Days: (companyToken) =>
      companyToken.toLowerCase() === token ? companyCount : 0,
    now,
  };
}
