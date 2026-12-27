import { z } from "zod";
import { JobId } from "./job.ts";
import { IsoDateTime } from "./primitives.ts";
import { Lease } from "./submission.ts";

/**
 * Lifecycle of one job we act on. docs/data-model.md explains each status.
 * The transition table below is the only way a status may change.
 */
export const ApplicationStatus = z.enum([
  "discovered",
  "filtered_out",
  "scored",
  "below_threshold",
  "tailoring",
  "ready_for_review",
  "approved",
  "submitting",
  "submitted",
  "needs_attention",
  "skipped",
  "closed",
  "rejected",
  "interviewing",
  "offer",
  "withdrawn",
]);
export type ApplicationStatus = z.infer<typeof ApplicationStatus>;

const TRANSITIONS: Readonly<Record<ApplicationStatus, readonly ApplicationStatus[]>> = {
  // needs_attention from discovered: the model refused or kept returning invalid output (docs/pipeline.md#failure-handling).
  discovered: ["filtered_out", "scored", "needs_attention", "closed"],
  // A human can promote a filtered-out or low-scoring job straight to tailoring.
  filtered_out: ["tailoring"],
  scored: ["below_threshold", "tailoring", "closed"],
  below_threshold: ["tailoring", "closed"],
  tailoring: ["ready_for_review", "needs_attention", "closed"],
  // Back to tailoring means "regenerate with my feedback".
  ready_for_review: ["approved", "skipped", "tailoring", "closed"],
  // Submission is only ever reachable from approved: nothing is sent without an approval.
  // `submitted` directly is assisted mode: you applied by hand from the packet (M6).
  approved: ["submitting", "submitted", "skipped", "closed"],
  // closed: the runner found the posting gone before filling anything (D-029).
  submitting: ["submitted", "needs_attention", "closed"],
  // From needs_attention a human retries, re-reviews, promotes to tailoring, gives up, or records a manual submission.
  needs_attention: ["approved", "ready_for_review", "tailoring", "skipped", "submitted", "closed"],
  submitted: ["rejected", "interviewing", "withdrawn"],
  interviewing: ["offer", "rejected", "withdrawn"],
  offer: ["withdrawn"],
  skipped: [],
  closed: [],
  rejected: [],
  withdrawn: [],
};

export function allowedTransitions(from: ApplicationStatus): readonly ApplicationStatus[] {
  return TRANSITIONS[from];
}

export function canTransition(from: ApplicationStatus, to: ApplicationStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export const TERMINAL_STATUSES: readonly ApplicationStatus[] = ApplicationStatus.options.filter(
  (status) => TRANSITIONS[status].length === 0,
);

/** Who caused a status change. */
export const Actor = z.enum(["system", "user", "auto_policy", "runner", "email"]);
export type Actor = z.infer<typeof Actor>;

export const StatusChange = z.object({
  from: ApplicationStatus,
  to: ApplicationStatus,
  at: IsoDateTime,
  actor: Actor,
  reason: z.string().optional(),
});
export type StatusChange = z.infer<typeof StatusChange>;

/** The fit score produced by the scoring step (docs/llm.md). */
export const FitScore = z.object({
  score: z.number().int().min(0).max(100),
  summary: z.string(),
  strengths: z.array(z.string()),
  gaps: z.array(z.string()),
  dealBreakers: z.array(z.string()),
  model: z.string(),
  scoredAt: IsoDateTime,
});
export type FitScore = z.infer<typeof FitScore>;

/**
 * The pipeline's unit of work: one per job that passed discovery (docs/data-model.md). Documents
 * live in `DocumentRevision` items, runner attempts in `SubmissionAttempt` items.
 */
export const Application = z.object({
  jobId: JobId,
  status: ApplicationStatus,
  history: z.array(StatusChange),
  filterReasons: z.array(z.string()),
  fit: FitScore.nullable(),
  /** Document revisions created so far; the next tailoring run or edit writes `revisions + 1`. */
  revisions: z.number().int().nonnegative().default(0),
  /** The revision approval pinned; the runner submits exactly this one and nothing else. */
  approvedRevision: z.number().int().positive().nullable().default(null),
  /** "Regenerate with feedback" stores this for the next tailor run, which clears it. */
  feedback: z.string().nullable().default(null),
  /** Open questions the latest revision waits on; approval is blocked while any remain. */
  openQuestionIds: z.array(z.string()).default([]),
  /** Set by the runner's claim while `submitting`; cleared by the result or the sweeper. */
  lease: Lease.nullable().default(null),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Application = z.infer<typeof Application>;

/** A fresh application as discovery creates it. */
export function newApplication(jobId: JobId, at: string): Application {
  return {
    jobId,
    status: "discovered",
    history: [],
    filterReasons: [],
    fit: null,
    revisions: 0,
    approvedRevision: null,
    feedback: null,
    openQuestionIds: [],
    lease: null,
    createdAt: at,
    updatedAt: at,
  };
}

export class InvalidTransitionError extends Error {
  readonly from: ApplicationStatus;
  readonly to: ApplicationStatus;

  constructor(from: ApplicationStatus, to: ApplicationStatus) {
    super(`Invalid application status transition: ${from} -> ${to}`);
    this.name = "InvalidTransitionError";
    this.from = from;
    this.to = to;
  }
}

/** Returns a copy of `app` in status `to` with the change appended to its history. */
export function transition<T extends Pick<Application, "status" | "history" | "updatedAt">>(
  app: T,
  to: ApplicationStatus,
  change: { at: string; actor: Actor; reason?: string },
): T {
  if (!canTransition(app.status, to)) {
    throw new InvalidTransitionError(app.status, to);
  }
  const entry: StatusChange = { from: app.status, to, at: change.at, actor: change.actor };
  if (change.reason !== undefined) entry.reason = change.reason;
  return { ...app, status: to, updatedAt: change.at, history: [...app.history, entry] };
}
