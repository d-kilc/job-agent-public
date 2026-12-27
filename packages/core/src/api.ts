import { z } from "zod";
import { AnswerValue, OpenQuestion, OpenQuestionStatus } from "./answers.ts";
import { Application, ApplicationStatus } from "./application.ts";
import { ConfigFileKind } from "./config.ts";
import { JobEvaluation } from "./evaluate.ts";
import { FormQuestions } from "./form.ts";
import { InboxEvent } from "./inbox.ts";
import { Job, JobId } from "./job.ts";
import { IsoDateTime } from "./primitives.ts";
import { Answer, Profile, SearchPreferences } from "./profile.ts";
import { Flags, JobRecord, LlmSpendDay } from "./records.ts";
import { DocumentRevision } from "./revision.ts";
import { RunnerState, SubmissionAttempt } from "./submission.ts";
import { FidelityReport } from "./tailoring.ts";

/**
 * Request and response shapes of the HTTP API (docs/frontend-and-api.md#api). The handler in
 * `services/api` validates with these; the web app parses responses with them. Nothing here
 * is generated: this file is the contract.
 */

// ---- Errors --------------------------------------------------------------------------------

export const ApiErrorCode = z.enum([
  "bad_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "internal",
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCode>;

export const ApiError = z.object({
  error: z.object({ code: ApiErrorCode, message: z.string() }),
});
export type ApiError = z.infer<typeof ApiError>;

// ---- Pagination ----------------------------------------------------------------------------

export const PAGE_LIMIT_DEFAULT = 50;
export const PAGE_LIMIT_MAX = 100;

export const PageQuery = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT),
});
export type PageQuery = z.infer<typeof PageQuery>;

// ---- Jobs ----------------------------------------------------------------------------------

/**
 * `GET /jobs`. Jobs are listed through the application status index or a company's board
 * (docs/data-model.md#dynamodb-single-table), so one of the two is required.
 */
export const JobsQuery = PageQuery.extend({
  status: ApplicationStatus.optional(),
  /** A board token from companies.yaml; every discovery ATS is searched for it. */
  company: z.string().trim().min(1).optional(),
}).refine((query) => query.status !== undefined || query.company !== undefined, {
  error: "status or company is required",
  path: ["status"],
});
export type JobsQuery = z.infer<typeof JobsQuery>;

export const JobListItem = z.object({
  job: JobRecord,
  /** Null only for a job whose application was never created (a crash between the two writes). */
  application: Application.nullable(),
});
export type JobListItem = z.infer<typeof JobListItem>;

export const JobsResponse = z.object({
  items: z.array(JobListItem),
  nextCursor: z.string().nullable(),
});
export type JobsResponse = z.infer<typeof JobsResponse>;

/** Statuses a human may promote straight to `tailoring` (the transition table allows each). */
export const PROMOTABLE_STATUSES: readonly ApplicationStatus[] = [
  "filtered_out",
  "below_threshold",
  "needs_attention",
];

// ---- Applications --------------------------------------------------------------------------

export const ApplicationsQuery = PageQuery.extend({ status: ApplicationStatus });
export type ApplicationsQuery = z.infer<typeof ApplicationsQuery>;

export const ApplicationListItem = z.object({
  application: Application,
  /** Null when the job record is missing (purged by hand). */
  job: JobRecord.nullable(),
  /** The latest revision, joined for the review queue's badges; null elsewhere. */
  revision: DocumentRevision.nullable().default(null),
});
export type ApplicationListItem = z.infer<typeof ApplicationListItem>;

export const ApplicationsResponse = z.object({
  items: z.array(ApplicationListItem),
  nextCursor: z.string().nullable(),
});
export type ApplicationsResponse = z.infer<typeof ApplicationsResponse>;

/**
 * The statuses `GET /applications/counts` counts: everything past scoring. The earlier ones hold
 * every posting ever found (tens of thousands), which the Jobs page browses.
 */
export const COUNTED_STATUSES: readonly ApplicationStatus[] = ApplicationStatus.options.filter(
  (status) => !["discovered", "filtered_out", "scored"].includes(status),
);

/** `GET /applications/counts`: applications per counted status, zeros included. */
export const ApplicationCountsResponse = z.object({
  counts: z.partialRecord(ApplicationStatus, z.number().int().nonnegative()),
});
export type ApplicationCountsResponse = z.infer<typeof ApplicationCountsResponse>;

/** `GET /applications/:jobId`. */
export const ApplicationDetail = z.object({
  job: JobRecord,
  /** The full posting from S3 (descriptions included); null when `posting.json` is gone. */
  posting: Job.nullable(),
  application: Application,
  evaluation: JobEvaluation.nullable(),
  /** Every revision, oldest first; the last one is what review shows. */
  revisions: z.array(DocumentRevision).default([]),
  /** The latest revision's full fidelity report: what was flagged and why; null when there is none. */
  fidelityReport: FidelityReport.nullable().default(null),
  questions: FormQuestions.nullable().default(null),
  /** The open questions this application waits on. */
  openQuestions: z.array(OpenQuestion).default([]),
  /** Runner attempts, oldest first, with their screenshot keys. */
  attempts: z.array(SubmissionAttempt).default([]),
  /** Emails linked to this application, oldest first (M8). */
  emails: z.array(InboxEvent).default([]),
});
export type ApplicationDetail = z.infer<typeof ApplicationDetail>;

export const ApplicationResponse = z.object({ application: Application });
export type ApplicationResponse = z.infer<typeof ApplicationResponse>;

/** `POST /runner/:jobId/result`: the application after the result and the finished attempt. */
export const RunnerResultResponse = z.object({
  application: Application,
  attempt: SubmissionAttempt,
});
export type RunnerResultResponse = z.infer<typeof RunnerResultResponse>;

const Reason = z.string().trim().min(1).max(500);

export const SkipRequest = z.object({ reason: Reason.optional() });
export type SkipRequest = z.infer<typeof SkipRequest>;

// ---- Review --------------------------------------------------------------------------------

/** `POST /applications/:jobId/approve`: the revision you looked at must still be the latest. */
export const ApproveRequest = z.object({
  revision: z.number().int().positive(),
  /** Required after a runner attempt that may have sent the form: you checked that it was not. */
  confirmNotSubmitted: z.boolean().default(false),
});
export type ApproveRequest = z.infer<typeof ApproveRequest>;

/** `POST /applications/:jobId/regenerate`: back to `tailoring` with your feedback. */
export const RegenerateRequest = z.object({ feedback: z.string().trim().min(1).max(2000) });
export type RegenerateRequest = z.infer<typeof RegenerateRequest>;

export const COVER_LETTER_MAX_CHARS = 6000;

/** `PUT /applications/:jobId/cover-letter`: a new revision with your text. */
export const CoverLetterPutRequest = z.object({
  text: z.string().trim().min(1).max(COVER_LETTER_MAX_CHARS),
});
export type CoverLetterPutRequest = z.infer<typeof CoverLetterPutRequest>;

/** `PUT /applications/:jobId/answers`: edited answers by question key; the rest are kept. */
export const AnswersPutRequest = z.object({
  answers: z.array(z.object({ key: z.string().min(1), value: AnswerValue })).min(1),
});
export type AnswersPutRequest = z.infer<typeof AnswersPutRequest>;

/** `GET /applications/:jobId/revisions/:rev`: one revision, for comparing or the packet. */
export const RevisionResponse = z.object({ revision: DocumentRevision });
export type RevisionResponse = z.infer<typeof RevisionResponse>;

/** `GET /profile`: your profile, so review can show the source text behind every generated line. */
export const ProfileResponse = z.object({ profile: Profile });
export type ProfileResponse = z.infer<typeof ProfileResponse>;

// ---- Open questions ------------------------------------------------------------------------

export const QuestionsQuery = z.object({ status: OpenQuestionStatus.default("open") });
export type QuestionsQuery = z.infer<typeof QuestionsQuery>;

export const QuestionsResponse = z.object({ items: z.array(OpenQuestion) });
export type QuestionsResponse = z.infer<typeof QuestionsResponse>;

/** `POST /questions/:id/answer`: your answer joins `answers.yaml` and the waiting jobs are re-answered. */
export const AnswerQuestionRequest = z.object({ answer: z.string().trim().min(1).max(2000) });
export type AnswerQuestionRequest = z.infer<typeof AnswerQuestionRequest>;

export const AnswerQuestionResponse = z.object({
  question: OpenQuestion,
  answer: Answer,
  /** Jobs whose answers were rewritten with the new entry. */
  reansweredJobIds: z.array(z.string()),
});
export type AnswerQuestionResponse = z.infer<typeof AnswerQuestionResponse>;

/**
 * Outcomes you record by hand (`POST /applications/:jobId/status`). Deliberately excludes
 * everything the pipeline, the approve endpoint or the runner own: `approved` needs a revision
 * check, and `submitting` is reachable only through a runner lease (invariant 2).
 */
export const ManualStatus = ApplicationStatus.extract([
  "submitted",
  "interviewing",
  "offer",
  "rejected",
  "withdrawn",
]);
export type ManualStatus = z.infer<typeof ManualStatus>;

export const ManualStatusRequest = z.object({ to: ManualStatus, reason: Reason.optional() });
export type ManualStatusRequest = z.infer<typeof ManualStatusRequest>;

// ---- Inbox (M8) ----------------------------------------------------------------------------

/** `GET /inbox`: emails no application claimed (or that you dismissed), newest first. */
export const InboxQuery = z.object({
  state: z.enum(["unmatched", "dismissed"]).default("unmatched"),
});
export type InboxQuery = z.infer<typeof InboxQuery>;

export const InboxResponse = z.object({ items: z.array(InboxEvent) });
export type InboxResponse = z.infer<typeof InboxResponse>;

/** `POST /inbox/:id/link`: attach an unmatched email to an application. Never changes a status. */
export const InboxLinkRequest = z.object({ jobId: JobId });
export type InboxLinkRequest = z.infer<typeof InboxLinkRequest>;

export const InboxEventResponse = z.object({ event: InboxEvent });
export type InboxEventResponse = z.infer<typeof InboxEventResponse>;

// ---- Artifacts -----------------------------------------------------------------------------

/** Where the web app may read: generated documents and the runner's screenshots (docs/data-model.md#s3-layout-artifacts-bucket). */
export const ARTIFACT_KEY_PREFIXES = ["jobs/", "attempts/"] as const;
/** Presigned URLs live this long (docs/frontend-and-api.md#endpoints). */
export const ARTIFACT_URL_TTL_SECONDS = 5 * 60;

/** True for a plain object key under `jobs/` or `attempts/`: no empty, `.` or `..` segments, no control characters. */
export function isArtifactKey(key: string): boolean {
  if (!ARTIFACT_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(key)) return false;
  const segments = key.split("/");
  return segments.length > 1 && segments.every((s) => s !== "" && s !== "." && s !== "..");
}

export const ArtifactKey = z
  .string()
  .max(1024)
  .refine(isArtifactKey, {
    error: `must be an object key under ${ARTIFACT_KEY_PREFIXES.join(" or ")}`,
  });
export type ArtifactKey = z.infer<typeof ArtifactKey>;

export const ArtifactUrlQuery = z.object({
  key: ArtifactKey,
  /** `attachment` makes the browser save the file; either way documents carry a readable name. */
  disposition: z.enum(["inline", "attachment"]).default("inline"),
});
export type ArtifactUrlQuery = z.infer<typeof ArtifactUrlQuery>;

export const ArtifactUrlResponse = z.object({ url: z.url(), expiresAt: IsoDateTime });
export type ArtifactUrlResponse = z.infer<typeof ArtifactUrlResponse>;

// ---- Settings ------------------------------------------------------------------------------

export const SpendSummary = LlmSpendDay.extend({
  budgetUsd: z.number().positive(),
  usedPercent: z.number().min(0),
});
export type SpendSummary = z.infer<typeof SpendSummary>;

export const DiscoverySummary = z.object({
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime,
  totalJobs: z.number().int().nonnegative(),
  failedCompanies: z.number().int().nonnegative(),
  newCount: z.number().int().nonnegative(),
  closedCount: z.number().int().nonnegative(),
  enqueuedCount: z.number().int().nonnegative(),
  pendingCount: z.number().int().nonnegative(),
});
export type DiscoverySummary = z.infer<typeof DiscoverySummary>;

/** `GET /settings`. */
export const Settings = z.object({
  flags: Flags,
  spend: SpendSummary,
  autonomy: z.object({
    mode: z.enum(["review_all", "auto_submit"]),
    autoSubmitMinScore: z.number().int().min(0).max(100),
    dailySubmissionCap: z.number().int().positive(),
    perCompanyCapPer30Days: z.number().int().positive(),
  }),
  submissionsToday: z.number().int().nonnegative(),
  /** The runner's last heartbeat and claim (`POST /runner/heartbeat`, `POST /runner/claim`). */
  runner: RunnerState,
  /** The ETag of each config file in the bucket, or null when it was never pushed. */
  config: z.record(ConfigFileKind, z.object({ etag: z.string() }).nullable()),
  /** The most recent discovery run, or null before the first. */
  discovery: DiscoverySummary.nullable(),
});
export type Settings = z.infer<typeof Settings>;

/** `PUT /settings/flags`: one or both switches. */
export const FlagsPatch = Flags.omit({ updatedAt: true })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, { error: "nothing to change" });
export type FlagsPatch = z.infer<typeof FlagsPatch>;

export const FlagsResponse = z.object({ flags: Flags });
export type FlagsResponse = z.infer<typeof FlagsResponse>;

/** `GET /settings/preferences`: the document and the ETag a later PUT must present. */
export const PreferencesResponse = z.object({
  preferences: SearchPreferences,
  etag: z.string().min(1),
});
export type PreferencesResponse = z.infer<typeof PreferencesResponse>;

/** `PUT /settings/preferences`. The write is conditional on `etag`; a mismatch is a 409. */
export const PreferencesPutRequest = z.object({
  preferences: SearchPreferences,
  etag: z.string().min(1),
});
export type PreferencesPutRequest = z.infer<typeof PreferencesPutRequest>;

// ---- Web app runtime configuration ---------------------------------------------------------

/** `/config.json`, generated at deploy time (docs/frontend-and-api.md#hosting). */
export const WebConfig = z.object({
  /** Where the API is mounted, e.g. "/api" (CloudFront proxies it to API Gateway). */
  apiBaseUrl: z.string().min(1),
  auth: z.object({
    region: z.string().min(1),
    userPoolId: z.string().min(1),
    clientId: z.string().min(1),
    /** The managed login host, e.g. "job-agent-123.auth.us-east-1.amazoncognito.com". */
    domain: z.string().min(1),
  }),
});
export type WebConfig = z.infer<typeof WebConfig>;
