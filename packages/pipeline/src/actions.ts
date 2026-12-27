import {
  PROMOTABLE_STATUSES,
  canTransition,
  transition,
  type Application,
  type ApplicationStatus,
  type JobId,
  type ManualStatus,
} from "@job-agent/core";
import type { Store } from "@job-agent/store";

/**
 * What a user-initiated status change produced. The API maps these to HTTP statuses; the CLI to
 * messages. Every change goes through `transition()` and a save conditional on the status that was
 * read, so two tabs (or a tab and the pipeline) can't both act on the same application.
 */
export type UserActionResult =
  | { outcome: "ok"; application: Application }
  | { outcome: "not_found" }
  /** The transition table doesn't allow it from the current status. */
  | { outcome: "invalid"; from: ApplicationStatus; to: ApplicationStatus }
  /** The status changed between the read and the write. */
  | { outcome: "conflict" };

export interface UserActionDeps {
  store: Pick<Store, "applications">;
  now: () => Date;
  /** Hands a promoted job to the tailor queue; without it the next discover run picks it up. */
  enqueueTailor?: (jobId: JobId) => Promise<void>;
}

async function applyUserTransition(
  deps: UserActionDeps,
  jobId: JobId,
  to: ApplicationStatus,
  options: { reason?: string; allowedFrom?: readonly ApplicationStatus[] },
): Promise<UserActionResult> {
  const current = await deps.store.applications.get(jobId);
  if (current === null) return { outcome: "not_found" };
  // A runner holds a `submitting` application under its lease: only its result or the sweeper
  // moves it, so its attempt is always finished and its lease cleared (invariant 2).
  const allowed =
    current.status !== "submitting" &&
    canTransition(current.status, to) &&
    (options.allowedFrom === undefined || options.allowedFrom.includes(current.status));
  if (!allowed) return { outcome: "invalid", from: current.status, to };
  const change: { at: string; actor: "user"; reason?: string } = {
    at: deps.now().toISOString(),
    actor: "user",
  };
  if (options.reason !== undefined) change.reason = options.reason;
  const next = transition(current, to, change);
  const saved = await deps.store.applications.save(next, current.status);
  return saved ? { outcome: "ok", application: next } : { outcome: "conflict" };
}

/** `filtered_out`, `below_threshold` or `needs_attention` → `tailoring`: you override the pipeline's verdict. */
export async function promoteJob(deps: UserActionDeps, jobId: JobId): Promise<UserActionResult> {
  const result = await applyUserTransition(deps, jobId, "tailoring", {
    reason: "promoted",
    allowedFrom: PROMOTABLE_STATUSES,
  });
  if (result.outcome === "ok" && deps.enqueueTailor !== undefined) await deps.enqueueTailor(jobId);
  return result;
}

/** → `skipped` with an optional reason (useful scoring feedback later). */
export function skipApplication(
  deps: UserActionDeps,
  jobId: JobId,
  reason?: string,
): Promise<UserActionResult> {
  return applyUserTransition(deps, jobId, "skipped", { reason });
}

/**
 * Records an outcome you learned about outside the system (applied by hand, interview, rejection,
 * offer, withdrawal). `ManualStatus` can't name `approved` or `submitting`, so this can never
 * start a submission (invariant 2).
 */
export function setManualStatus(
  deps: UserActionDeps,
  jobId: JobId,
  to: ManualStatus,
  reason?: string,
): Promise<UserActionResult> {
  return applyUserTransition(deps, jobId, to, { reason });
}
