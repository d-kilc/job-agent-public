import {
  transition,
  type Application,
  type HeartbeatResponse,
  type JobId,
  type RunnerResultRequest,
  type RunnerState,
  type SubmissionAttempt,
} from "@job-agent/core";
import { attemptFileKeys, type Store } from "@job-agent/store";
import type { StageLogger } from "../log.ts";
import { leaseExpiry } from "./claim.ts";

export interface LeaseDeps {
  store: Store;
  now: () => Date;
  log: StageLogger;
}

/** The sweeper raises the stale-runner signal after this long without a heartbeat while work waits. */
export const RUNNER_STALE_HOURS = 48;

/** `POST /runner/heartbeat`: a `ja-runner run` started. */
export async function runnerHeartbeat(
  deps: Pick<LeaseDeps, "store" | "now">,
  runnerVersion: string | undefined,
): Promise<RunnerState> {
  return deps.store.runner.update({
    lastHeartbeatAt: deps.now().toISOString(),
    ...(runnerVersion === undefined ? {} : { runnerVersion }),
  });
}

export function holdsLease(app: Application, owner: string, now: Date): boolean {
  return (
    app.status === "submitting" &&
    app.lease !== null &&
    app.lease.owner === owner &&
    app.lease.expiresAt > now.toISOString()
  );
}

/**
 * `POST /runner/:jobId/heartbeat`: extends a live lease by another `LEASE_MINUTES`, and tells
 * the runner whether it may still submit. `lost` means the lease expired, the sweeper took the
 * application, or someone else holds it; the runner must stop before clicking submit.
 */
export async function heartbeatApplication(
  deps: Pick<LeaseDeps, "store" | "now">,
  jobId: JobId,
  owner: string,
): Promise<HeartbeatResponse> {
  const now = deps.now();
  const [app, flags] = await Promise.all([
    deps.store.applications.get(jobId),
    deps.store.flags.get(),
  ]);
  const lost: HeartbeatResponse = {
    lease: "lost",
    leaseExpiresAt: null,
    submissionsEnabled: flags.submissionsEnabled,
  };
  if (!app?.lease || !holdsLease(app, owner, now)) return lost;
  const extended: Application = {
    ...app,
    updatedAt: now.toISOString(),
    lease: { ...app.lease, expiresAt: leaseExpiry(now) },
  };
  const saved = await deps.store.applications.save(extended, "submitting");
  if (!saved) return lost;
  return {
    lease: "held",
    leaseExpiresAt: extended.lease?.expiresAt ?? null,
    submissionsEnabled: flags.submissionsEnabled,
  };
}

export type ResultOutcome =
  | { outcome: "ok"; application: Application; attempt: SubmissionAttempt }
  | { outcome: "not_found" }
  /** The application is not in `submitting` under this owner (and this is not a late result). */
  | { outcome: "not_leased"; status: Application["status"] }
  | { outcome: "conflict" };

const LEASE_EXPIRED_REASON = "lease_expired";

/**
 * `POST /runner/:jobId/result`: the attempt's outcome, recorded once. `submitted` also counts
 * towards the company's 30-day cap. A late result (the sweeper already moved the application to
 * `needs_attention: lease_expired`) is still recorded: a late `submitted` moves it to
 * `submitted`, since the form was in fact sent; anything else just completes the attempt.
 */
export async function recordResult(
  deps: LeaseDeps,
  jobId: JobId,
  owner: string,
  body: RunnerResultRequest,
): Promise<ResultOutcome> {
  const now = deps.now();
  const at = now.toISOString();
  const app = await deps.store.applications.get(jobId);
  if (app === null) return { outcome: "not_found" };

  const live = app.status === "submitting" && app.lease?.owner === owner;
  const late =
    app.status === "needs_attention" &&
    app.history.at(-1)?.reason === LEASE_EXPIRED_REASON &&
    app.history.at(-1)?.from === "submitting";
  if (!live && !late) return { outcome: "not_leased", status: app.status };

  const startedAt = live ? app.lease?.attemptStartedAt : latestAttemptStart(app);
  const attempt =
    startedAt === undefined || startedAt === null
      ? null
      : await deps.store.attempts.get(jobId, startedAt);
  if (attempt?.owner !== owner) {
    return { outcome: "not_leased", status: app.status };
  }
  if (late && attempt.reason !== LEASE_EXPIRED_REASON) {
    // Already finished by a result: a second report must not change anything.
    return { outcome: "conflict" };
  }

  const job = await deps.store.jobs.get(jobId);
  const keys = job === null ? null : attemptFileKeys(job, attempt.startedAt);
  const finished: SubmissionAttempt = {
    ...attempt,
    finishedAt: at,
    outcome: body.outcome,
    reason: body.outcome === "needs_attention" ? body.reason : null,
    fieldKeys: body.outcome === "needs_attention" ? body.fieldKeys : [],
    evidence: body.evidence,
    artifacts: {
      beforeSubmit: body.artifacts.beforeSubmit && keys ? keys.beforeSubmit : null,
      afterSubmit: body.artifacts.afterSubmit && keys ? keys.afterSubmit : null,
      trace: body.artifacts.trace && keys ? keys.trace : null,
    },
  };

  let next: Application;
  if (live) {
    const change = { at, actor: "runner" as const };
    switch (body.outcome) {
      case "submitted":
        next = transition(app, "submitted", { ...change, reason: "confirmed" });
        break;
      case "needs_attention":
        next = transition(app, "needs_attention", { ...change, reason: body.reason });
        break;
      case "closed":
        next = transition(app, "closed", { ...change, reason: "posting_gone" });
        break;
    }
    next = { ...next, lease: null };
  } else if (body.outcome === "submitted") {
    next = transition(app, "submitted", {
      at,
      actor: "runner",
      reason: "confirmed (late result, after the lease expired)",
    });
  } else {
    next = app;
  }

  if (next !== app) {
    const saved = await deps.store.applications.save(next, app.status);
    if (!saved) return { outcome: "conflict" };
  }
  await deps.store.attempts.put(finished);
  if (body.outcome === "submitted" && job !== null) {
    await deps.store.counters.recordCompanySubmission(job.ats, job.companyToken, jobId, at);
  }
  deps.log.info("runner result", {
    jobId,
    outcome: body.outcome,
    reason: finished.reason,
    fieldKeys: finished.fieldKeys,
    late,
  });
  return { outcome: "ok", application: next, attempt: finished };
}

function latestAttemptStart(app: Application): string | null {
  // The sweeper clears the lease; the attempt start is the moment the claim moved to submitting.
  const claim = [...app.history].reverse().find((h) => h.to === "submitting");
  return claim?.at ?? null;
}

export interface SweepResult {
  /** Applications moved to `needs_attention: lease_expired`. */
  expired: JobId[];
  approvedWaiting: number;
  /** True when approved applications wait and no runner has checked in for `RUNNER_STALE_HOURS`. */
  runnerStale: boolean;
}

/**
 * The sweeper (docs/pipeline.md#7-sweeper): expired `submitting` leases become `needs_attention`,
 * never a retry, because a crash mid-submit may have submitted. Also reports whether work waits
 * for a runner that has gone quiet, for the alarm.
 */
export async function sweepLeases(deps: LeaseDeps): Promise<SweepResult> {
  const now = deps.now();
  const at = now.toISOString();
  const expired: JobId[] = [];
  const submitting = await listAll(deps.store, "submitting");
  for (const app of submitting) {
    if (app.lease !== null && app.lease.expiresAt > at) continue;
    const next: Application = {
      ...transition(app, "needs_attention", {
        at,
        actor: "system",
        reason: LEASE_EXPIRED_REASON,
      }),
      lease: null,
    };
    const saved = await deps.store.applications.save(next, "submitting");
    if (!saved) continue;
    const startedAt = app.lease?.attemptStartedAt ?? latestAttemptStart(app);
    const attempt = startedAt === null ? null : await deps.store.attempts.get(app.jobId, startedAt);
    if (attempt !== null && attempt.outcome === null) {
      await deps.store.attempts.put({
        ...attempt,
        finishedAt: at,
        outcome: "needs_attention",
        reason: LEASE_EXPIRED_REASON,
        evidence: "no result before the lease expired: check whether the form was submitted",
      });
    }
    deps.log.warn("lease expired", { jobId: app.jobId, owner: app.lease?.owner ?? null });
    expired.push(app.jobId);
  }

  const approved = await listAll(deps.store, "approved");
  const runner = await deps.store.runner.get();
  const staleBefore = new Date(now.getTime() - RUNNER_STALE_HOURS * 60 * 60 * 1000).toISOString();
  const runnerStale =
    approved.length > 0 &&
    (runner.lastHeartbeatAt === null || runner.lastHeartbeatAt < staleBefore);
  return { expired, approvedWaiting: approved.length, runnerStale };
}

async function listAll(store: Store, status: Application["status"]): Promise<Application[]> {
  const items: Application[] = [];
  let cursor: string | null = null;
  do {
    const page = await store.applications.listByStatus(status, { cursor, limit: 100 });
    items.push(...page.items);
    cursor = page.cursor;
  } while (cursor !== null);
  return items;
}
