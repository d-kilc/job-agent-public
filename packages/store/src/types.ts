import type {
  Application,
  ApplicationStatus,
  DiscoveryAts,
  DiscoveryRunRecord,
  DocumentRevision,
  Flags,
  FormQuestions,
  InboxEvent,
  InboxPlacement,
  IsoDate,
  Job,
  JobEvaluation,
  JobId,
  JobRecord,
  LlmSpendDay,
  OpenQuestion,
  OpenQuestionStatus,
  RunnerState,
  SubmissionAttempt,
  VerificationCode,
} from "@job-agent/core";

/** One page of a paginated query. `cursor` is opaque; pass it back to get the next page. */
export interface Page<T> {
  items: T[];
  cursor: string | null;
}

export interface PageOptions {
  limit?: number;
  cursor?: string | null;
  /** Oldest first when true; newest first by default. */
  ascending?: boolean;
}

/** The light projection of a stored job that discovery and the filters work with. */
export interface JobSummary {
  id: JobId;
  companyToken: string;
  companyName: string;
  title: string;
  postedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  contentHash: string;
  missedRuns: number;
}

export interface JobRepository {
  get(jobId: JobId): Promise<JobRecord | null>;
  /**
   * Creates the job record if it doesn't exist (descriptions are not stored here: see `JobRecord`).
   * Returns false when it already did, and nothing is written.
   */
  create(job: Job): Promise<boolean>;
  /** The board listed the job again: refresh `lastSeenAt` and `contentHash`, reset the miss count. */
  markSeen(jobId: JobId, seen: { lastSeenAt: string; contentHash: string }): Promise<void>;
  /** The board didn't list the job: adds one miss and returns the new consecutive count. */
  recordMiss(jobId: JobId): Promise<number>;
  /** Every stored job of a board, as summaries (closed detection compares them with the run). */
  listByCompany(ats: DiscoveryAts, companyToken: string): Promise<JobSummary[]>;
  summaries(jobIds: readonly JobId[]): Promise<JobSummary[]>;
  /** Full records for the given ids, in the given order; unknown ids are left out. */
  getMany(jobIds: readonly JobId[]): Promise<JobRecord[]>;
  /**
   * Deletes every item in the job's partition (job, application, evaluation and anything later
   * milestones add). Returns how many items were removed. Used by `ja purge`.
   */
  purge(jobId: JobId): Promise<number>;
}

export interface ApplicationRepository {
  get(jobId: JobId): Promise<Application | null>;
  /** Creates the application if none exists for the job. Returns false when one already did. */
  create(application: Application): Promise<boolean>;
  /**
   * Writes `next` only while the stored status is still `expectedStatus` (and, when given, the
   * revision counter is still `expectedRevisions`), so two workers can't both act on the same
   * message or both append the same revision. Returns false when the condition fails.
   */
  save(
    next: Application,
    expectedStatus: ApplicationStatus,
    expectedRevisions?: number,
  ): Promise<boolean>;
  listByStatus(status: ApplicationStatus, options?: PageOptions): Promise<Page<Application>>;
  /** How many applications are in `status`; reads the whole status, so not for `discovered`. */
  countByStatus(status: ApplicationStatus): Promise<number>;
  /** Applications in `status` whose last change is at or after `since` (ISO timestamp). */
  listByStatusSince(status: ApplicationStatus, since: string): Promise<Application[]>;
  /** Applications for the given job ids, in the given order; jobs without one are left out. */
  getMany(jobIds: readonly JobId[]): Promise<Application[]>;
  /**
   * The runner's claim (docs/data-model.md#idempotency-and-concurrency): writes `next` (already
   * `submitting` with its lease) only while the stored status is still `approved`, and takes one
   * of the day's `cap` submissions, in one transaction. `lost` means another runner got there
   * first or the status moved; `cap_reached` means nothing was written.
   */
  claim(next: Application, day: IsoDate, cap: number): Promise<ClaimWriteResult>;
}

export type ClaimWriteResult = "claimed" | "lost" | "cap_reached";

/** Runner attempts, one item per claim (docs/data-model.md#entities). */
export interface AttemptRepository {
  /** Creates or replaces the attempt with this `startedAt` (the result finishes what the claim began). */
  put(attempt: SubmissionAttempt): Promise<void>;
  get(jobId: JobId, startedAt: string): Promise<SubmissionAttempt | null>;
  /** Every attempt of the job, oldest first. */
  list(jobId: JobId): Promise<SubmissionAttempt[]>;
}

/**
 * Classified inbound emails (docs/email.md). One item per message id; where it is listed (an
 * application's timeline, unmatched, dismissed) follows from `jobId` and `dismissedAt`.
 */
export interface InboxRepository {
  /** Stores a new event; false when this message id was already processed (a redelivery). */
  put(event: InboxEvent): Promise<boolean>;
  get(id: string): Promise<InboxEvent | null>;
  /**
   * Replaces the event only while its stored placement is still `expected` (so linking or
   * dismissing twice, or from two tabs, writes once). False when the condition fails.
   */
  update(next: InboxEvent, expected: InboxPlacement): Promise<boolean>;
  /** The emails of one application, oldest first. */
  listForJob(jobId: JobId): Promise<InboxEvent[]>;
  /** Unmatched or dismissed emails, newest first, at most `limit`. */
  list(placement: Exclude<InboxPlacement, "matched">, limit?: number): Promise<InboxEvent[]>;
  delete(id: string): Promise<void>;
}

/** Emailed codes waiting for the runner; each expires after `VERIFICATION_CODE_TTL_MINUTES`. */
export interface VerificationCodeRepository {
  /** Idempotent: the same message id writes the same item. */
  put(code: VerificationCode): Promise<void>;
  /** Unexpired codes received at or after `since`, newest first. */
  listSince(since: string, now: Date): Promise<VerificationCode[]>;
}

export interface RunnerRepository {
  get(): Promise<RunnerState>;
  /** Merges `patch` into the stored state. */
  update(patch: Partial<RunnerState>): Promise<RunnerState>;
}

export interface EvaluationRepository {
  put(evaluation: JobEvaluation): Promise<void>;
  get(jobId: JobId): Promise<JobEvaluation | null>;
}

/** Append-only document revisions (docs/documents.md#revisions). */
export interface RevisionRepository {
  /** Appends the revision; false when that `rev` already exists for the job (a lost race). */
  put(revision: DocumentRevision): Promise<boolean>;
  get(jobId: JobId, rev: number): Promise<DocumentRevision | null>;
  /** Every revision of the job, oldest first. */
  list(jobId: JobId): Promise<DocumentRevision[]>;
  latest(jobId: JobId): Promise<DocumentRevision | null>;
}

export interface FormQuestionRepository {
  put(questions: FormQuestions): Promise<void>;
  get(jobId: JobId): Promise<FormQuestions | null>;
}

export interface OpenQuestionRepository {
  get(id: string): Promise<OpenQuestion | null>;
  /**
   * Creates the question when it is new; otherwise adds `question.jobIds` to the stored
   * question's waiting list. Returns the stored question either way.
   */
  ask(question: OpenQuestion): Promise<OpenQuestion>;
  /** Records your answer (the bank entry it became) and moves the question to `answered`. */
  markAnswered(id: string, answerId: string, at: string): Promise<OpenQuestion | null>;
  /** Questions in `status`, oldest first. */
  listByStatus(status: OpenQuestionStatus): Promise<OpenQuestion[]>;
}

export interface RunRepository {
  put(run: DiscoveryRunRecord): Promise<void>;
  listForDay(day: IsoDate): Promise<DiscoveryRunRecord[]>;
  /** The most recent run on `day` or the day before, if any. */
  latest(now: Date): Promise<DiscoveryRunRecord | null>;
}

export interface FlagRepository {
  /** The stored flags, or the defaults when none were ever written. */
  get(): Promise<Flags>;
  set(patch: Partial<Omit<Flags, "updatedAt">>, at: Date): Promise<Flags>;
}

export interface CounterRepository {
  /** Adds one or more LLM calls' cost to the day's counter and returns the new total. */
  addLlmSpend(day: IsoDate, costUsd: number, calls: number): Promise<LlmSpendDay>;
  llmSpend(day: IsoDate): Promise<LlmSpendDay>;
  /** Takes one of the day's `cap` submissions atomically. Returns false when the cap is reached. */
  reserveSubmission(day: IsoDate, cap: number): Promise<boolean>;
  submissions(day: IsoDate): Promise<number>;
  recordCompanySubmission(
    ats: DiscoveryAts,
    companyToken: string,
    jobId: JobId,
    submittedAt: string,
  ): Promise<void>;
  companySubmissionsSince(ats: DiscoveryAts, companyToken: string, since: string): Promise<number>;
}

export interface StoredObject {
  body: string;
  /** The storage ETag, quoted as S3 returns it. */
  etag: string;
}

export interface PutObjectOptions {
  contentType?: string;
  /** Write only if the current ETag matches (an optimistic lock). */
  ifMatch?: string;
  /** Write only if no object exists yet. */
  ifNoneMatch?: "*";
}

/** S3, or its in-memory stand-in: text objects with ETags and conditional writes. */
export interface ObjectStore {
  get(key: string): Promise<StoredObject | null>;
  head(key: string): Promise<{ etag: string } | null>;
  /** Throws `PreconditionFailedError` when an `ifMatch`/`ifNoneMatch` condition fails. */
  put(key: string, body: string, options?: PutObjectOptions): Promise<{ etag: string }>;
  /** Every key under `prefix`, sorted. */
  list(prefix: string): Promise<string[]>;
  /** Removes the object; a missing key is not an error. */
  delete(key: string): Promise<void>;
  /** Binary objects (PDFs). No conditions: revision files are written once under a fresh prefix. */
  putBytes(key: string, body: Uint8Array, contentType: string): Promise<{ etag: string }>;
  getBytes(key: string): Promise<Uint8Array | null>;
}

export interface Store {
  jobs: JobRepository;
  applications: ApplicationRepository;
  evaluations: EvaluationRepository;
  revisions: RevisionRepository;
  formQuestions: FormQuestionRepository;
  openQuestions: OpenQuestionRepository;
  attempts: AttemptRepository;
  inbox: InboxRepository;
  codes: VerificationCodeRepository;
  runner: RunnerRepository;
  runs: RunRepository;
  flags: FlagRepository;
  counters: CounterRepository;
  objects: ObjectStore;
}

export class PreconditionFailedError extends Error {
  readonly key: string;

  constructor(key: string, options?: ErrorOptions) {
    super(`precondition failed for ${key}: the object changed since it was read`, options);
    this.name = "PreconditionFailedError";
    this.key = key;
  }
}
