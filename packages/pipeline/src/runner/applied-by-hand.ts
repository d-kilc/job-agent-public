import { canTransition, transition, type Application, type JobId } from "@job-agent/core";
import type { Store } from "@job-agent/store";
import type { ReviewActionResult } from "../review.ts";

/**
 * Assisted mode in one server-side step (D-029): the approve checks, then `approved` and
 * `submitted` recorded together with a single conditional write, so the runner can never find a
 * half-done one in `approved`. One you approved earlier goes straight to `submitted`; the write
 * fails if a runner has claimed it since. Counts towards the company's 30-day cap like any submission.
 */
export async function appliedByHand(
  deps: { store: Store; now: () => Date },
  jobId: JobId,
  revision: number,
): Promise<ReviewActionResult> {
  const app = await deps.store.applications.get(jobId);
  if (app === null) return { outcome: "not_found" };
  if (app.status !== "approved" && !canTransition(app.status, "approved")) {
    return { outcome: "invalid", from: app.status, to: "approved" };
  }
  if (app.revisions === 0) return { outcome: "blocked", reason: "no_revision" };
  if (revision !== app.revisions) return { outcome: "blocked", reason: "not_latest_revision" };
  if (app.openQuestionIds.length > 0) return { outcome: "blocked", reason: "open_questions" };
  const at = deps.now().toISOString();
  const approved: Application = {
    ...(app.status === "approved" ? app : transition(app, "approved", { at, actor: "user" })),
    approvedRevision: revision,
  };
  const next = transition(approved, "submitted", {
    at,
    actor: "user",
    reason: "applied by hand (assisted mode)",
  });
  const saved = await deps.store.applications.save(next, app.status, app.revisions);
  if (!saved) return { outcome: "conflict" };
  const job = await deps.store.jobs.get(jobId);
  if (job !== null) {
    await deps.store.counters.recordCompanySubmission(job.ats, job.companyToken, jobId, at);
  }
  return { outcome: "ok", application: next };
}
