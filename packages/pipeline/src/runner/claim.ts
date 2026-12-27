import {
  LEASE_MINUTES,
  isoDay,
  transition,
  type Application,
  type ApplicationPacket,
  type ClaimOutcome,
  type ClaimRequest,
  type DocumentRevision,
  type JobRecord,
  type SubmissionAttempt,
} from "@job-agent/core";
import { attemptFileKeys, type ConfigLoader, type Store } from "@job-agent/store";
import { COMPANY_CAP_WINDOW_DAYS } from "../filters/history.ts";
import type { StageLogger } from "../log.ts";
import { buildFillPlan } from "./plan.ts";

/** Presigned URLs for the runner: GET for the documents, PUT for its evidence. */
export interface ArtifactSigner {
  /** `contentDisposition` sets the header S3 answers with, so a download gets a readable name. */
  getUrl(key: string, ttlSeconds: number, contentDisposition?: string): Promise<string>;
  putUrl(key: string, ttlSeconds: number, contentType: string): Promise<string>;
}

export interface RunnerDeps {
  store: Store;
  config: ConfigLoader;
  sign: ArtifactSigner;
  now: () => Date;
  log: StageLogger;
}

/** Documents are read within the lease; evidence may be uploaded after a long wait for a human. */
export const DOCUMENT_URL_TTL_SECONDS = LEASE_MINUTES * 60;
export const UPLOAD_URL_TTL_SECONDS = 60 * 60;
/** Approved applications looked at per claim before giving up (each page is one query). */
const CLAIM_SCAN_LIMIT = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

export type ClaimResult =
  | { outcome: Exclude<ClaimOutcome, "claimed"> }
  | {
      outcome: "claimed";
      packet: ApplicationPacket;
      application: Application;
      attempt: SubmissionAttempt;
    };

export function leaseExpiry(now: Date): string {
  return new Date(now.getTime() + LEASE_MINUTES * 60 * 1000).toISOString();
}

/**
 * `POST /runner/claim` (docs/data-model.md#idempotency-and-concurrency): the kill switch and the
 * pause first, then the oldest approved application whose ATS this runner drives and whose
 * company is under its 30-day cap, claimed with one conditional transaction that also takes a
 * daily submission. A lost race moves on to the next; a full day stops.
 */
export async function claimApplication(
  deps: RunnerDeps,
  request: ClaimRequest,
  owner: string,
): Promise<ClaimResult> {
  const now = deps.now();
  const at = now.toISOString();
  await deps.store.runner.update({
    lastHeartbeatAt: at,
    lastClaimAt: at,
    runnerVersion: request.runnerVersion ?? null,
  });
  const flags = await deps.store.flags.get();
  if (!flags.submissionsEnabled) return { outcome: "submissions_disabled" };
  if (!flags.pipelineEnabled) return { outcome: "pipeline_paused" };
  const { autonomy } = (await deps.config.load("preferences")).value;
  const capSince = new Date(now.getTime() - COMPANY_CAP_WINDOW_DAYS * DAY_MS).toISOString();

  let cursor: string | null = null;
  let scanned = 0;
  do {
    const page = await deps.store.applications.listByStatus("approved", {
      ascending: true,
      cursor,
      limit: 25,
    });
    for (const app of page.items) {
      scanned += 1;
      const job = await deps.store.jobs.get(app.jobId);
      if (job === null) {
        deps.log.warn("approved application without a job record", { jobId: app.jobId });
        continue;
      }
      if (!request.ats.includes(job.ats)) continue;
      if (app.approvedRevision === null) {
        deps.log.warn("approved application without a pinned revision", { jobId: app.jobId });
        continue;
      }
      const companyCount = await deps.store.counters.companySubmissionsSince(
        job.ats,
        job.companyToken,
        capSince,
      );
      if (companyCount >= autonomy.perCompanyCapPer30Days) {
        deps.log.info("company cap reached; skipping", { jobId: app.jobId, companyCount });
        continue;
      }
      const next: Application = {
        ...transition(app, "submitting", { at, actor: "runner", reason: "claimed" }),
        lease: { owner, expiresAt: leaseExpiry(now), attemptStartedAt: at },
      };
      const written = await deps.store.applications.claim(
        next,
        isoDay(now),
        autonomy.dailySubmissionCap,
      );
      if (written === "cap_reached") {
        deps.log.info("daily submission cap reached", { cap: autonomy.dailySubmissionCap });
        return { outcome: "daily_cap_reached" };
      }
      if (written === "lost") {
        deps.log.info("claim lost to another writer", { jobId: app.jobId });
        continue;
      }
      const attempt: SubmissionAttempt = {
        jobId: app.jobId,
        startedAt: at,
        owner,
        revision: app.approvedRevision,
        finishedAt: null,
        outcome: null,
        reason: null,
        fieldKeys: [],
        evidence: null,
        artifacts: { beforeSubmit: null, afterSubmit: null, trace: null },
      };
      await deps.store.attempts.put(attempt);
      const packet = await buildPacket(deps, job, next, attempt);
      deps.log.info("claimed", { jobId: app.jobId, owner, revision: attempt.revision });
      return { outcome: "claimed", packet, application: next, attempt };
    }
    cursor = page.cursor;
  } while (cursor !== null && scanned < CLAIM_SCAN_LIMIT);
  return { outcome: "nothing_approved" };
}

async function buildPacket(
  deps: RunnerDeps,
  job: JobRecord,
  app: Application,
  attempt: SubmissionAttempt,
): Promise<ApplicationPacket> {
  const [revision, questions] = await Promise.all([
    deps.store.revisions.get(job.id, attempt.revision),
    deps.store.formQuestions.get(job.id),
  ]);
  if (revision === null) {
    throw new Error(`revision ${String(attempt.revision)} of ${job.id} is missing`);
  }
  const keys = attemptFileKeys(job, attempt.startedAt);
  const lease = app.lease;
  if (lease === null) throw new Error("a claimed application must hold a lease");
  const [resume, coverLetter, beforeSubmit, afterSubmit, trace] = await Promise.all([
    documentUrl(deps, revision.files.resumePdf),
    documentUrl(deps, revision.files.coverLetterPdf),
    deps.sign.putUrl(keys.beforeSubmit, UPLOAD_URL_TTL_SECONDS, "image/png"),
    deps.sign.putUrl(keys.afterSubmit, UPLOAD_URL_TTL_SECONDS, "image/png"),
    deps.sign.putUrl(keys.trace, UPLOAD_URL_TTL_SECONDS, "application/zip"),
  ]);
  return {
    jobId: job.id,
    ats: job.ats,
    applyUrl: job.applyUrl,
    title: job.title,
    companyName: job.companyName,
    revision: revision.rev,
    attemptStartedAt: attempt.startedAt,
    leaseExpiresAt: lease.expiresAt,
    expectedQuestions: questions,
    plan: buildFillPlan(revision, questions?.questions ?? []),
    documents: { resume, coverLetter },
    artifactUploadUrls: { beforeSubmit, afterSubmit, trace },
  };
}

function documentUrl(
  deps: Pick<RunnerDeps, "sign">,
  key: DocumentRevision["files"]["resumePdf"],
): Promise<string | null> {
  return key === null ? Promise.resolve(null) : deps.sign.getUrl(key, DOCUMENT_URL_TTL_SECONDS);
}
