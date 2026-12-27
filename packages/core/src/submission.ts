import { z } from "zod";
import { AnswerValue } from "./answers.ts";
import { DiscoveryAts } from "./ats.ts";
import { FormQuestions, QuestionKind } from "./form.ts";
import { JobId } from "./job.ts";
import { IsoDateTime } from "./primitives.ts";

/**
 * Submission by the local runner (docs/runner.md, docs/data-model.md#idempotency-and-concurrency).
 * Everything the API and the runner exchange is declared here, so both validate the same shapes.
 */

/** How long a claim holds an application before the sweeper gives it up; heartbeats extend it. */
export const LEASE_MINUTES = 15;

/** The ATSes the runner has an adapter for. Lever and Ashby join in M9. */
export const RUNNER_ATS: readonly DiscoveryAts[] = ["greenhouse"];

/** Who holds an application in `submitting`, and until when. */
export const Lease = z.object({
  /** The runner id: a short digest of its token, so the same token always claims as the same owner. */
  owner: z.string().min(1),
  expiresAt: IsoDateTime,
  /** The `SubmissionAttempt.startedAt` this lease belongs to. */
  attemptStartedAt: IsoDateTime,
});
export type Lease = z.infer<typeof Lease>;

// ---- The fill plan -------------------------------------------------------------------------

/** Which rendered document a file field gets. */
export const PlanDocument = z.enum(["resume", "cover_letter"]);
export type PlanDocument = z.infer<typeof PlanDocument>;

/**
 * One field the runner fills: the reviewed answer, as the form wants it. File fields name the
 * document; choice fields carry option values (the adapter picks the option by value, then
 * confirms the rendered label).
 */
export const FillPlanItem = z.object({
  fieldKey: z.string().min(1),
  label: z.string(),
  kind: QuestionKind,
  required: z.boolean(),
  value: AnswerValue,
  document: PlanDocument.nullable(),
});
export type FillPlanItem = z.infer<typeof FillPlanItem>;

export const FillPlan = z.array(FillPlanItem);
export type FillPlan = z.infer<typeof FillPlan>;

// ---- Attempts ------------------------------------------------------------------------------

/** Why an attempt ended in `needs_attention` (docs/runner.md#run-sequence). */
export const AttemptFailureReason = z.enum([
  /** The live form differs from the questions that were reviewed. */
  "form_changed",
  /** A planned or required field could not be filled or read back. */
  "fill_failed",
  /** A captcha or interactive check stayed unsolved. */
  "challenge_timeout",
  /** The form asked for an emailed code and none arrived in time. */
  "verification_timeout",
  /** The form rejected the submission with field errors. */
  "validation_errors",
  /** Submit was clicked and the result could not be classified: a human must check. */
  "unknown_outcome",
  /** An exception; whether submit was clicked is recorded in `evidence`. */
  "error",
  /** The sweeper found the lease expired without a result. */
  "lease_expired",
]);
export type AttemptFailureReason = z.infer<typeof AttemptFailureReason>;

export const AttemptOutcome = z.enum(["submitted", "needs_attention", "closed"]);
export type AttemptOutcome = z.infer<typeof AttemptOutcome>;

/** The object keys of an attempt's evidence; null until uploaded. */
export const AttemptArtifacts = z.object({
  beforeSubmit: z.string().nullable(),
  afterSubmit: z.string().nullable(),
  trace: z.string().nullable(),
});
export type AttemptArtifacts = z.infer<typeof AttemptArtifacts>;

/**
 * One runner attempt on an application. Created by the claim, finished by the result or the
 * sweeper. Holds field keys and outcomes, never values (invariant 5).
 */
export const SubmissionAttempt = z.object({
  jobId: JobId,
  startedAt: IsoDateTime,
  owner: z.string().min(1),
  /** The approved revision the attempt submitted. */
  revision: z.number().int().positive(),
  finishedAt: IsoDateTime.nullable(),
  outcome: AttemptOutcome.nullable(),
  reason: AttemptFailureReason.nullable(),
  /** Field keys the failure concerned (missing, unfilled, rejected); keys only. */
  fieldKeys: z.array(z.string()),
  /** What proved the outcome: a confirmation URL or heading, or a short error description. */
  evidence: z.string().nullable(),
  artifacts: AttemptArtifacts,
});
export type SubmissionAttempt = z.infer<typeof SubmissionAttempt>;

/** The runner's last sign of life, shown on Settings and watched by the stale-runner alarm. */
export const RunnerState = z.object({
  lastHeartbeatAt: IsoDateTime.nullable(),
  lastClaimAt: IsoDateTime.nullable(),
  runnerVersion: z.string().nullable(),
});
export type RunnerState = z.infer<typeof RunnerState>;

export const DEFAULT_RUNNER_STATE: RunnerState = {
  lastHeartbeatAt: null,
  lastClaimAt: null,
  runnerVersion: null,
};

// ---- Runner API ----------------------------------------------------------------------------

/** `POST /runner/claim`: which ATSes this runner build can drive. */
export const ClaimRequest = z.object({
  ats: z
    .array(DiscoveryAts)
    .min(1)
    .default([...RUNNER_ATS]),
  runnerVersion: z.string().max(100).optional(),
});
export type ClaimRequest = z.infer<typeof ClaimRequest>;

/** Everything the runner needs for one claimed application (docs/runner.md#the-application-packet). */
export const ApplicationPacket = z.object({
  jobId: JobId,
  ats: DiscoveryAts,
  applyUrl: z.url(),
  title: z.string(),
  companyName: z.string(),
  revision: z.number().int().positive(),
  attemptStartedAt: IsoDateTime,
  leaseExpiresAt: IsoDateTime,
  /** What was reviewed; null when the form was never fetched (the runner then inspects and stops if anything is required). */
  expectedQuestions: FormQuestions.nullable(),
  plan: FillPlan,
  /** Presigned GET URLs for the approved revision's PDFs. */
  documents: z.object({ resume: z.url().nullable(), coverLetter: z.url().nullable() }),
  /** Presigned PUT URLs, scoped to this attempt's prefix. */
  artifactUploadUrls: z.object({ beforeSubmit: z.url(), afterSubmit: z.url(), trace: z.url() }),
});
export type ApplicationPacket = z.infer<typeof ApplicationPacket>;

export const ClaimOutcome = z.enum([
  "claimed",
  "nothing_approved",
  "submissions_disabled",
  "pipeline_paused",
  "daily_cap_reached",
]);
export type ClaimOutcome = z.infer<typeof ClaimOutcome>;

export const ClaimResponse = z.object({
  outcome: ClaimOutcome,
  packet: ApplicationPacket.nullable(),
});
export type ClaimResponse = z.infer<typeof ClaimResponse>;

/** `POST /runner/:jobId/heartbeat`: extends the lease; also the pre-submit confirmation. */
export const HeartbeatResponse = z.object({
  lease: z.enum(["held", "lost"]),
  leaseExpiresAt: IsoDateTime.nullable(),
  /** The kill switch, read fresh: the runner must not click submit when this is false. */
  submissionsEnabled: z.boolean(),
});
export type HeartbeatResponse = z.infer<typeof HeartbeatResponse>;

/**
 * `GET /runner/:jobId/verification-code` (M8): the newest emailed code that arrived since the
 * attempt started and may belong to this application, or null. Only the lease holder gets one.
 */
export const VerificationCodeResponse = z.object({
  lease: z.enum(["held", "lost"]),
  code: z.string().nullable(),
  receivedAt: IsoDateTime.nullable(),
});
export type VerificationCodeResponse = z.infer<typeof VerificationCodeResponse>;

/** Which artifacts the runner uploaded to the URLs it was given. */
export const UploadedArtifacts = z.object({
  beforeSubmit: z.boolean().default(false),
  afterSubmit: z.boolean().default(false),
  trace: z.boolean().default(false),
});
export type UploadedArtifacts = z.infer<typeof UploadedArtifacts>;

const Evidence = z.string().trim().max(1000);

/** `POST /runner/:jobId/result`. A late result after the lease expired is still recorded (D-029). */
export const RunnerResultRequest = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("submitted"),
    evidence: Evidence,
    artifacts: UploadedArtifacts.prefault({}),
  }),
  z.object({
    outcome: z.literal("needs_attention"),
    reason: AttemptFailureReason.exclude(["lease_expired"]),
    fieldKeys: z.array(z.string().max(200)).max(200).default([]),
    evidence: Evidence.nullable().default(null),
    artifacts: UploadedArtifacts.prefault({}),
  }),
  z.object({
    /** The posting is gone (404 or "no longer accepting applications") before anything was filled. */
    outcome: z.literal("closed"),
    evidence: Evidence,
    artifacts: UploadedArtifacts.prefault({}),
  }),
]);
export type RunnerResultRequest = z.infer<typeof RunnerResultRequest>;

/** `POST /runner/heartbeat`: the runner is alive (sent once per `ja-runner run`). */
export const RunnerHeartbeatRequest = z.object({ runnerVersion: z.string().max(100).optional() });
export type RunnerHeartbeatRequest = z.infer<typeof RunnerHeartbeatRequest>;

/** `GET /runner/status`: what `ja-runner status` prints. */
export const RunnerStatusResponse = z.object({
  submissionsEnabled: z.boolean(),
  pipelineEnabled: z.boolean(),
  approved: z.number().int().nonnegative(),
  submitting: z.number().int().nonnegative(),
  submissionsToday: z.number().int().nonnegative(),
  dailySubmissionCap: z.number().int().positive(),
  runner: RunnerState,
});
export type RunnerStatusResponse = z.infer<typeof RunnerStatusResponse>;

/** `POST /applications/:jobId/applied-by-hand`: one server-side step for assisted mode (D-029). */
export const AppliedByHandRequest = z.object({ revision: z.number().int().positive() });
export type AppliedByHandRequest = z.infer<typeof AppliedByHandRequest>;

/**
 * True when the attempt ended unclearly after submit may have been clicked: the form may have
 * been sent. Approving again then needs you to confirm it was not (invariant 2: once per job).
 * Field errors, a changed form, a failed fill and an error before the click are safe to retry.
 */
export function attemptMayHaveSubmitted(attempt: SubmissionAttempt): boolean {
  if (attempt.outcome === "submitted") return true;
  if (attempt.outcome !== "needs_attention") return false;
  switch (attempt.reason) {
    case "lease_expired":
    case "unknown_outcome":
    case "challenge_timeout":
    case "verification_timeout":
      return true;
    case "error":
      return !(attempt.evidence ?? "").startsWith("before clicking submit");
    case "form_changed":
    case "fill_failed":
    case "validation_errors":
    case null:
      return false;
  }
}
