import {
  COUNTED_STATUSES,
  DiscoveryAts,
  FidelityReport,
  Job,
  type Application,
  type ApplicationCountsResponse,
  type ApplicationDetail,
  type ApplicationStatus,
  type ApplicationsQuery,
  type ApplicationsResponse,
  type DocumentRevision,
  type JobId,
  type JobRecord,
  type JobsQuery,
  type JobsResponse,
} from "@job-agent/core";
import { postingKey, type JobSummary, type Store } from "@job-agent/store";
import { badRequest } from "./errors.ts";

function byId<T extends { id: string }>(items: T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}

function byJobId(items: Application[]): Map<string, Application> {
  return new Map(items.map((item) => [item.jobId, item]));
}

/** Newest first; the id breaks ties so paging is stable. */
function newestFirst(a: JobSummary, b: JobSummary): number {
  return b.firstSeenAt.localeCompare(a.firstSeenAt) || a.id.localeCompare(b.id);
}

function offsetCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  const offset = Number(cursor);
  if (!Number.isInteger(offset) || offset < 0) throw badRequest("invalid cursor");
  return offset;
}

/**
 * `GET /jobs`. By status: a page of the status index joined with the job records. By company:
 * every discovery ATS is asked for the board (a token is unique per ATS, not across them), the
 * result is sorted newest first and paged by offset, since one board holds at most a few hundred jobs.
 */
export async function listJobs(store: Store, query: JobsQuery): Promise<JobsResponse> {
  if (query.company === undefined) {
    if (query.status === undefined) throw badRequest("status or company is required");
    const page = await store.applications.listByStatus(query.status, {
      limit: query.limit,
      cursor: query.cursor,
    });
    const jobs = byId(await store.jobs.getMany(page.items.map((app) => app.jobId)));
    return {
      items: page.items.flatMap((application) => {
        const job = jobs.get(application.jobId);
        return job ? [{ job, application }] : [];
      }),
      nextCursor: page.cursor,
    };
  }

  const token = query.company;
  const boards = await Promise.all(
    DiscoveryAts.options.map((ats) => store.jobs.listByCompany(ats, token)),
  );
  let summaries = boards.flat().sort(newestFirst);
  let applications: Map<string, Application> | undefined;
  if (query.status !== undefined) {
    applications = byJobId(await store.applications.getMany(summaries.map((s) => s.id)));
    summaries = summaries.filter((s) => applications?.get(s.id)?.status === query.status);
  }
  const offset = offsetCursor(query.cursor);
  const slice = summaries.slice(offset, offset + query.limit);
  const ids: JobId[] = slice.map((s) => s.id);
  const [records, apps] = await Promise.all([
    store.jobs.getMany(ids),
    applications === undefined ? store.applications.getMany(ids) : Promise.resolve([]),
  ]);
  const appsById = applications ?? byJobId(apps);
  const end = offset + slice.length;
  return {
    items: records.map((job: JobRecord) => ({ job, application: appsById.get(job.id) ?? null })),
    nextCursor: end < summaries.length ? String(end) : null,
  };
}

/** Statuses whose list joins the latest revision (the review queue's badges need it). */
const WITH_REVISION: readonly ApplicationStatus[] = [
  "ready_for_review",
  "needs_attention",
  "approved",
];

/**
 * `GET /applications`: a page of one status, newest change first, with each job's record and,
 * for the review statuses, the latest revision.
 */
export async function listApplications(
  store: Store,
  query: ApplicationsQuery,
): Promise<ApplicationsResponse> {
  const page = await store.applications.listByStatus(query.status, {
    limit: query.limit,
    cursor: query.cursor,
  });
  const withRevision = WITH_REVISION.includes(query.status);
  const [jobs, revisions] = await Promise.all([
    store.jobs.getMany(page.items.map((app) => app.jobId)).then(byId),
    Promise.all(
      page.items.map((app) =>
        withRevision && app.revisions > 0
          ? store.revisions.latest(app.jobId)
          : Promise.resolve(null),
      ),
    ),
  ]);
  return {
    items: page.items.map((application, i) => ({
      application,
      job: jobs.get(application.jobId) ?? null,
      revision: revisions[i] ?? null,
    })),
    nextCursor: page.cursor,
  };
}

/** `GET /applications/counts`. */
export async function countApplications(store: Store): Promise<ApplicationCountsResponse> {
  const counts = await Promise.all(
    COUNTED_STATUSES.map(
      async (status) => [status, await store.applications.countByStatus(status)] as const,
    ),
  );
  return { counts: Object.fromEntries(counts) };
}

/** The latest revision's fidelity report from the bucket; null when missing or unreadable. */
async function loadFidelityReport(
  store: Store,
  revision: DocumentRevision | undefined,
): Promise<FidelityReport | null> {
  const key = revision?.files.fidelityJson ?? null;
  if (key === null) return null;
  const object = await store.objects.get(key);
  if (object === null) return null;
  try {
    return FidelityReport.parse(JSON.parse(object.body));
  } catch {
    return null;
  }
}

/** `GET /applications/:jobId`, or null when the job or its application doesn't exist. */
export async function applicationDetail(
  store: Store,
  jobId: JobId,
): Promise<ApplicationDetail | null> {
  const [job, application, evaluation, revisions, questions, attempts, emails] = await Promise.all([
    store.jobs.get(jobId),
    store.applications.get(jobId),
    store.evaluations.get(jobId),
    store.revisions.list(jobId),
    store.formQuestions.get(jobId),
    store.attempts.list(jobId),
    store.inbox.listForJob(jobId),
  ]);
  if (job === null || application === null) return null;
  const [object, fidelityReport, openQuestions] = await Promise.all([
    store.objects.get(postingKey(job)),
    loadFidelityReport(store, revisions.at(-1)),
    Promise.all(application.openQuestionIds.map((id) => store.openQuestions.get(id))),
  ]);
  const posting = object === null ? null : Job.safeParse(JSON.parse(object.body));
  return {
    job,
    posting: posting?.success === true ? posting.data : null,
    application,
    evaluation,
    revisions,
    fidelityReport,
    questions,
    openQuestions: openQuestions.filter((q) => q !== null),
    attempts,
    emails,
  };
}
