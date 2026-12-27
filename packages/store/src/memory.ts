import { createHash } from "node:crypto";
import {
  DEFAULT_FLAGS,
  DEFAULT_RUNNER_STATE,
  isoDay,
  toJobRecord,
  type Application,
  type ApplicationStatus,
  type DiscoveryAts,
  type DiscoveryRunRecord,
  type DocumentRevision,
  type Flags,
  type FormQuestions,
  type InboxEvent,
  type IsoDate,
  type Job,
  type JobEvaluation,
  type JobId,
  type JobRecord,
  type LlmSpendDay,
  type OpenQuestion,
  type RunnerState,
  type SubmissionAttempt,
  type VerificationCode,
  VERIFICATION_CODE_TTL_MINUTES,
  inboxPlacement,
} from "@job-agent/core";
import {
  PreconditionFailedError,
  type JobSummary,
  type ObjectStore,
  type Page,
  type PageOptions,
  type PutObjectOptions,
  type Store,
  type StoredObject,
} from "./types.ts";

function clone<T>(value: T): T {
  return structuredClone(value);
}

function summaryOf(job: JobRecord): JobSummary {
  return {
    id: job.id,
    companyToken: job.companyToken,
    companyName: job.companyName,
    title: job.title,
    postedAt: job.postedAt,
    firstSeenAt: job.firstSeenAt,
    lastSeenAt: job.lastSeenAt,
    contentHash: job.contentHash,
    missedRuns: job.missedRuns,
  };
}

function paginate<T>(sorted: T[], options: PageOptions): Page<T> {
  const start =
    options.cursor === undefined || options.cursor === null ? 0 : Number(options.cursor);
  const limit = options.limit ?? sorted.length;
  const items = sorted.slice(start, start + limit).map(clone);
  const end = start + items.length;
  return { items, cursor: end < sorted.length ? String(end) : null };
}

/** S3 ETags for single-part uploads are the quoted MD5 of the body; the memory store mirrors that. */
export function etagOf(body: string): string {
  return `"${createHash("md5").update(body).digest("hex")}"`;
}

export function createMemoryObjectStore(): ObjectStore & { keys(): string[] } {
  const objects = new Map<string, StoredObject>();
  const binaries = new Map<string, Uint8Array>();
  const allKeys = () => [...new Set([...objects.keys(), ...binaries.keys()])];
  return {
    keys: () => allKeys().sort(),
    list: (prefix) =>
      Promise.resolve(
        allKeys()
          .filter((key) => key.startsWith(prefix))
          .sort((a, b) => (a < b ? -1 : 1)),
      ),
    delete: (key) => {
      objects.delete(key);
      binaries.delete(key);
      return Promise.resolve();
    },
    putBytes: (key, body) => {
      objects.delete(key);
      binaries.set(key, new Uint8Array(body));
      const etag = `"${createHash("md5").update(body).digest("hex")}"`;
      return Promise.resolve({ etag });
    },
    getBytes: (key) => {
      const found = binaries.get(key);
      return Promise.resolve(found === undefined ? null : new Uint8Array(found));
    },
    get: (key) => Promise.resolve(objects.get(key) ?? null),
    head: (key) => {
      const found = objects.get(key);
      return Promise.resolve(found ? { etag: found.etag } : null);
    },
    put: async (key, body, options: PutObjectOptions = {}) => {
      await Promise.resolve();
      binaries.delete(key);
      const current = objects.get(key);
      if (options.ifNoneMatch === "*" && current) throw new PreconditionFailedError(key);
      if (options.ifMatch !== undefined && current?.etag !== options.ifMatch) {
        throw new PreconditionFailedError(key);
      }
      const etag = etagOf(body);
      objects.set(key, { body, etag });
      return { etag };
    },
  };
}

/**
 * The same contract as the DynamoDB store, in memory: conditional creates and saves, pagination,
 * atomic counters. Handler and stage tests run against this; the integration suite checks that the
 * DynamoDB implementation behaves identically.
 */
export function createMemoryStore(): Store {
  const jobs = new Map<JobId, JobRecord>();
  const applications = new Map<JobId, Application>();
  const evaluations = new Map<JobId, JobEvaluation>();
  const revisions = new Map<JobId, Map<number, DocumentRevision>>();
  const formQuestions = new Map<JobId, FormQuestions>();
  const openQuestions = new Map<string, OpenQuestion>();
  const attempts = new Map<JobId, Map<string, SubmissionAttempt>>();
  const runs: DiscoveryRunRecord[] = [];
  const inbox = new Map<string, InboxEvent>();
  const codes = new Map<string, VerificationCode>();
  const llmSpend = new Map<IsoDate, LlmSpendDay>();
  const submissions = new Map<IsoDate, number>();
  const companySubmissions = new Map<string, string[]>();
  let flags: Flags = { ...DEFAULT_FLAGS };
  let runnerState: RunnerState = { ...DEFAULT_RUNNER_STATE };

  const lastChange = (app: Application) => `${app.updatedAt}#${app.jobId}`;
  const byStatus = (status: ApplicationStatus) =>
    [...applications.values()]
      .filter((app) => app.status === status)
      .sort((a, b) => lastChange(a).localeCompare(lastChange(b)));

  return {
    jobs: {
      get: (jobId) => Promise.resolve(jobs.has(jobId) ? clone(jobs.get(jobId) ?? null) : null),
      create: (job: Job) => {
        if (jobs.has(job.id)) return Promise.resolve(false);
        jobs.set(job.id, toJobRecord(clone(job)));
        return Promise.resolve(true);
      },
      markSeen: (jobId, seen) => {
        const job = jobs.get(jobId);
        if (job) jobs.set(jobId, { ...job, ...seen, missedRuns: 0 });
        return Promise.resolve();
      },
      recordMiss: (jobId) => {
        const job = jobs.get(jobId);
        if (!job) throw new Error(`no job ${jobId}`);
        const next = { ...job, missedRuns: job.missedRuns + 1 };
        jobs.set(jobId, next);
        return Promise.resolve(next.missedRuns);
      },
      listByCompany: (ats: DiscoveryAts, token: string) =>
        Promise.resolve(
          [...jobs.values()]
            .filter(
              (job) => job.ats === ats && job.companyToken.toLowerCase() === token.toLowerCase(),
            )
            .sort((a, b) => a.firstSeenAt.localeCompare(b.firstSeenAt))
            .map(summaryOf),
        ),
      summaries: (ids) =>
        Promise.resolve(
          ids.flatMap((id) => {
            const job = jobs.get(id);
            return job ? [summaryOf(job)] : [];
          }),
        ),
      getMany: (ids) =>
        Promise.resolve(
          ids.flatMap((id) => {
            const job = jobs.get(id);
            return job ? [clone(job)] : [];
          }),
        ),
      purge: (jobId) => {
        let removed = 0;
        if (jobs.delete(jobId)) removed += 1;
        if (applications.delete(jobId)) removed += 1;
        if (evaluations.delete(jobId)) removed += 1;
        if (formQuestions.delete(jobId)) removed += 1;
        removed += revisions.get(jobId)?.size ?? 0;
        revisions.delete(jobId);
        removed += attempts.get(jobId)?.size ?? 0;
        attempts.delete(jobId);
        return Promise.resolve(removed);
      },
    },

    applications: {
      get: (jobId) => Promise.resolve(clone(applications.get(jobId) ?? null)),
      create: (application) => {
        if (applications.has(application.jobId)) return Promise.resolve(false);
        applications.set(application.jobId, clone(application));
        return Promise.resolve(true);
      },
      save: (next, expectedStatus, expectedRevisions) => {
        const current = applications.get(next.jobId);
        if (current?.status !== expectedStatus) return Promise.resolve(false);
        if (expectedRevisions !== undefined && current.revisions !== expectedRevisions) {
          return Promise.resolve(false);
        }
        applications.set(next.jobId, clone(next));
        return Promise.resolve(true);
      },
      listByStatus: (status, options = {}) => {
        const sorted = byStatus(status);
        if (options.ascending !== true) sorted.reverse();
        return Promise.resolve(paginate(sorted, options));
      },
      countByStatus: (status) => Promise.resolve(byStatus(status).length),
      listByStatusSince: (status, since) =>
        Promise.resolve(
          byStatus(status)
            .filter((app) => lastChange(app) >= since)
            .map(clone),
        ),
      getMany: (ids) =>
        Promise.resolve(
          ids.flatMap((id) => {
            const app = applications.get(id);
            return app ? [clone(app)] : [];
          }),
        ),
      claim: (next, day, cap) => {
        const current = applications.get(next.jobId);
        if (current?.status !== "approved") return Promise.resolve("lost");
        const taken = submissions.get(day) ?? 0;
        if (taken >= cap) return Promise.resolve("cap_reached");
        submissions.set(day, taken + 1);
        applications.set(next.jobId, clone(next));
        return Promise.resolve("claimed");
      },
    },

    attempts: {
      put: (attempt) => {
        const forJob = attempts.get(attempt.jobId) ?? new Map<string, SubmissionAttempt>();
        forJob.set(attempt.startedAt, clone(attempt));
        attempts.set(attempt.jobId, forJob);
        return Promise.resolve();
      },
      get: (jobId, startedAt) =>
        Promise.resolve(clone(attempts.get(jobId)?.get(startedAt) ?? null)),
      list: (jobId) =>
        Promise.resolve(
          [...(attempts.get(jobId)?.values() ?? [])]
            .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
            .map(clone),
        ),
    },

    runner: {
      get: () => Promise.resolve({ ...runnerState }),
      update: (patch) => {
        runnerState = { ...runnerState, ...patch };
        return Promise.resolve({ ...runnerState });
      },
    },

    evaluations: {
      put: (evaluation) => {
        evaluations.set(evaluation.jobId, clone(evaluation));
        return Promise.resolve();
      },
      get: (jobId) => Promise.resolve(clone(evaluations.get(jobId) ?? null)),
    },

    revisions: {
      put: (revision) => {
        const forJob = revisions.get(revision.jobId) ?? new Map<number, DocumentRevision>();
        if (forJob.has(revision.rev)) return Promise.resolve(false);
        forJob.set(revision.rev, clone(revision));
        revisions.set(revision.jobId, forJob);
        return Promise.resolve(true);
      },
      get: (jobId, rev) => Promise.resolve(clone(revisions.get(jobId)?.get(rev) ?? null)),
      list: (jobId) =>
        Promise.resolve(
          [...(revisions.get(jobId)?.values() ?? [])].sort((a, b) => a.rev - b.rev).map(clone),
        ),
      latest: (jobId) => {
        const all = [...(revisions.get(jobId)?.values() ?? [])].sort((a, b) => b.rev - a.rev);
        return Promise.resolve(clone(all[0] ?? null));
      },
    },

    formQuestions: {
      put: (questions) => {
        formQuestions.set(questions.jobId, clone(questions));
        return Promise.resolve();
      },
      get: (jobId) => Promise.resolve(clone(formQuestions.get(jobId) ?? null)),
    },

    openQuestions: {
      get: (id) => Promise.resolve(clone(openQuestions.get(id) ?? null)),
      ask: (question) => {
        const current = openQuestions.get(question.id);
        if (current === undefined) {
          openQuestions.set(question.id, clone(question));
          return Promise.resolve(clone(question));
        }
        const jobIds = [...new Set([...current.jobIds, ...question.jobIds])];
        const next = { ...current, jobIds };
        openQuestions.set(question.id, next);
        return Promise.resolve(clone(next));
      },
      markAnswered: (id, answerId, at) => {
        const current = openQuestions.get(id);
        if (current === undefined) return Promise.resolve(null);
        const next: OpenQuestion = { ...current, status: "answered", answeredAt: at, answerId };
        openQuestions.set(id, next);
        return Promise.resolve(clone(next));
      },
      listByStatus: (status) =>
        Promise.resolve(
          [...openQuestions.values()]
            .filter((q) => q.status === status)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
            .map(clone),
        ),
    },

    inbox: {
      put: (event) => {
        if (inbox.has(event.id)) return Promise.resolve(false);
        inbox.set(event.id, clone(event));
        return Promise.resolve(true);
      },
      get: (id) => Promise.resolve(clone(inbox.get(id) ?? null)),
      update: (next, expected) => {
        const current = inbox.get(next.id);
        if (current === undefined || inboxPlacement(current) !== expected) {
          return Promise.resolve(false);
        }
        inbox.set(next.id, clone(next));
        return Promise.resolve(true);
      },
      listForJob: (jobId) =>
        Promise.resolve(
          [...inbox.values()]
            .filter((e) => e.jobId === jobId)
            .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id))
            .map(clone),
        ),
      list: (placement, limit = 100) =>
        Promise.resolve(
          [...inbox.values()]
            .filter((e) => inboxPlacement(e) === placement)
            .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || b.id.localeCompare(a.id))
            .slice(0, limit)
            .map(clone),
        ),
      delete: (id) => {
        inbox.delete(id);
        return Promise.resolve();
      },
    },

    codes: {
      put: (code) => {
        codes.set(`${code.receivedAt}#${code.messageId}`, clone(code));
        return Promise.resolve();
      },
      listSince: (since, now) => {
        const expiry = VERIFICATION_CODE_TTL_MINUTES * 60_000;
        return Promise.resolve(
          [...codes.values()]
            .filter(
              (c) => c.receivedAt >= since && Date.parse(c.receivedAt) + expiry > now.getTime(),
            )
            .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
            .map(clone),
        );
      },
    },

    runs: {
      put: (run) => {
        const index = runs.findIndex((r) => r.startedAt === run.startedAt);
        if (index >= 0) runs[index] = clone(run);
        else runs.push(clone(run));
        return Promise.resolve();
      },
      listForDay: (day) =>
        Promise.resolve(
          runs
            .filter((run) => run.startedAt.slice(0, 10) === day)
            .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
            .map(clone),
        ),
      latest: (now) => {
        const yesterday = isoDay(new Date(now.getTime() - 24 * 60 * 60 * 1000));
        const candidates = runs
          .filter((run) => {
            const day = run.startedAt.slice(0, 10);
            return day === isoDay(now) || day === yesterday;
          })
          .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
        return Promise.resolve(clone(candidates[0] ?? null));
      },
    },

    flags: {
      get: () => Promise.resolve({ ...flags }),
      set: (patch, at) => {
        flags = { ...flags, ...patch, updatedAt: at.toISOString() };
        return Promise.resolve({ ...flags });
      },
    },

    counters: {
      addLlmSpend: (day, costUsd, calls) => {
        const current = llmSpend.get(day) ?? { day, costUsd: 0, calls: 0 };
        const next = { day, costUsd: current.costUsd + costUsd, calls: current.calls + calls };
        llmSpend.set(day, next);
        return Promise.resolve({ ...next });
      },
      llmSpend: (day) =>
        Promise.resolve({ ...(llmSpend.get(day) ?? { day, costUsd: 0, calls: 0 }) }),
      reserveSubmission: (day, cap) => {
        const current = submissions.get(day) ?? 0;
        if (current >= cap) return Promise.resolve(false);
        submissions.set(day, current + 1);
        return Promise.resolve(true);
      },
      submissions: (day) => Promise.resolve(submissions.get(day) ?? 0),
      recordCompanySubmission: (ats, token, jobId, submittedAt) => {
        const key = `${ats}:${token.toLowerCase()}`;
        const list = companySubmissions.get(key) ?? [];
        list.push(`${submittedAt}#${jobId}`);
        companySubmissions.set(key, list);
        return Promise.resolve();
      },
      companySubmissionsSince: (ats, token, since) =>
        Promise.resolve(
          (companySubmissions.get(`${ats}:${token.toLowerCase()}`) ?? []).filter(
            (sk) => sk >= since,
          ).length,
        ),
    },

    objects: createMemoryObjectStore(),
  };
}
