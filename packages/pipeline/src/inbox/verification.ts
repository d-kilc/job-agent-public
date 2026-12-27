import type { JobId, VerificationCodeResponse } from "@job-agent/core";
import type { Store } from "@job-agent/store";
import { holdsLease } from "../runner/lease.ts";
import { companyMatches } from "./match.ts";

/**
 * `GET /runner/:jobId/verification-code` (docs/runner.md#challenges): the newest unexpired code
 * that arrived after the attempt started and may belong to this application. A code matched to
 * this job wins; an unmatched one counts only when its ATS and company (where known) agree with
 * the job. Codes matched to another job never do. Only the lease holder gets an answer.
 */
export async function verificationCodeFor(
  deps: { store: Pick<Store, "applications" | "jobs" | "codes">; now: () => Date },
  jobId: JobId,
  owner: string,
): Promise<VerificationCodeResponse> {
  const now = deps.now();
  const app = await deps.store.applications.get(jobId);
  if (!app?.lease || !holdsLease(app, owner, now)) {
    return { lease: "lost", code: null, receivedAt: null };
  }
  const job = await deps.store.jobs.get(jobId);
  const codes = await deps.store.codes.listSince(app.lease.attemptStartedAt, now);
  const fits = codes.find(
    (c) =>
      c.jobId === jobId ||
      (c.jobId === null &&
        job !== null &&
        (c.ats === null || c.ats === job.ats) &&
        (c.companyHint === null || companyMatches(c.companyHint, job))),
  );
  return { lease: "held", code: fits?.code ?? null, receivedAt: fits?.receivedAt ?? null };
}
