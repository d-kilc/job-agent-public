import type {
  ApplicationStatus,
  AttemptArtifacts,
  ConfigFileKind,
  DiscoveryAts,
  InboxPlacement,
  IsoDate,
  JobId,
  OpenQuestionStatus,
  RevisionFiles,
} from "@job-agent/core";

/** Key builders for the single table (docs/data-model.md#dynamodb-single-table). */
export const keys = {
  job: (jobId: JobId) => ({ pk: `JOB#${jobId}`, sk: "JOB" }),
  application: (jobId: JobId) => ({ pk: `JOB#${jobId}`, sk: "APP" }),
  evaluation: (jobId: JobId) => ({ pk: `JOB#${jobId}`, sk: "EVAL" }),
  revision: (jobId: JobId, rev: number) => ({ pk: `JOB#${jobId}`, sk: revisionSk(rev) }),
  formQuestions: (jobId: JobId) => ({ pk: `JOB#${jobId}`, sk: "QUESTIONS" }),
  openQuestion: (id: string) => ({ pk: `QUESTION#${id}`, sk: "QUESTION" }),
  attempt: (jobId: JobId, startedAt: string) => ({
    pk: `JOB#${jobId}`,
    sk: `ATTEMPT#${startedAt}`,
  }),
  inboxEvent: (id: string) => ({ pk: `EMAIL#${id}`, sk: "EMAIL" }),
  verificationCode: (receivedAt: string, messageId: string) => ({
    pk: "CODE",
    sk: `${receivedAt}#${messageId}`,
  }),
  run: (day: IsoDate, startedAt: string) => ({ pk: `RUN#${day}`, sk: startedAt }),
  flags: { pk: "CONFIG", sk: "FLAGS" },
  runner: { pk: "CONFIG", sk: "RUNNER" },
  counter: (day: IsoDate, name: "SUBMISSIONS" | "LLM_COST") => ({ pk: `COUNTER#${day}`, sk: name }),
  companySubmission: (ats: DiscoveryAts, token: string, submittedAt: string, jobId: JobId) => ({
    pk: companySubmissionPk(ats, token),
    sk: `${submittedAt}#${jobId}`,
  }),
} as const;

/** `DOC#0001`: zero-padded so a key-order query returns revisions in order. */
export function revisionSk(rev: number): string {
  return `DOC#${String(rev).padStart(4, "0")}`;
}

export function openQuestionGsiPk(status: OpenQuestionStatus): string {
  return `QSTATUS#${status}`;
}

export function companySubmissionPk(ats: DiscoveryAts, token: string): string {
  return `COMPANYSUB#${ats}:${token.toLowerCase()}`;
}

/** Where an inbox event is listed: `INBOX#JOB#<jobId>`, `INBOX#unmatched` or `INBOX#dismissed`. */
export function inboxGsiPk(event: { jobId: JobId | null }, placement: InboxPlacement): string {
  return placement === "matched" && event.jobId !== null
    ? `INBOX#JOB#${event.jobId}`
    : `INBOX#${placement === "matched" ? "unmatched" : placement}`;
}

/** Unmatched and dismissed emails expire after this long, like the raw mail (TTL). */
export const UNMATCHED_EMAIL_RETENTION_DAYS = 90;

/** Raw inbound mail as SES stored it (docs/data-model.md#s3-layout-artifacts-bucket). */
export const INBOX_RAW_PREFIX = "inbox/raw/";

export function inboxRawKey(messageId: string): string {
  return `${INBOX_RAW_PREFIX}${messageId}`;
}

export function companyGsiPk(ats: DiscoveryAts, token: string): string {
  return `COMPANY#${ats}:${token.toLowerCase()}`;
}

export function statusGsiPk(status: ApplicationStatus): string {
  return `STATUS#${status}`;
}

export function applicationGsiSk(updatedAt: string, jobId: JobId): string {
  return `${updatedAt}#${jobId}`;
}

/** Discovery runs and daily counters expire after this long (docs/data-model.md#retention). */
export const SHORT_RETENTION_DAYS = 90;

/** The DynamoDB TTL attribute: epoch seconds. */
export function ttlFor(at: Date, days: number = SHORT_RETENTION_DAYS): number {
  return Math.floor(at.getTime() / 1000) + days * 24 * 60 * 60;
}

/** Job ids contain colons, so S3 keys use path segments (docs/data-model.md#s3-layout-artifacts-bucket). */
export function jobPrefix(job: { ats: DiscoveryAts; companyToken: string; externalId: string }) {
  return `jobs/${job.ats}/${job.companyToken.toLowerCase()}/${job.externalId}`;
}

export function postingKey(job: {
  ats: DiscoveryAts;
  companyToken: string;
  externalId: string;
}): string {
  return `${jobPrefix(job)}/posting.json`;
}

/** The file names under `config/` in the bucket, by role. */
export const CONFIG_FILE_NAMES: Readonly<Record<ConfigFileKind, string>> = {
  profile: "profile.yaml",
  preferences: "preferences.yaml",
  answers: "answers.yaml",
  companies: "companies.yaml",
};

export function configKey(kind: ConfigFileKind): string {
  return `config/${CONFIG_FILE_NAMES[kind]}`;
}

interface JobRef {
  ats: DiscoveryAts;
  companyToken: string;
  externalId: string;
}

export function questionsKey(job: JobRef): string {
  return `${jobPrefix(job)}/questions.json`;
}

export function revisionPrefix(job: JobRef, rev: number): string {
  return `${jobPrefix(job)}/rev-${String(rev)}`;
}

/**
 * Runner evidence lives under its own top-level prefix so one lifecycle rule can expire it
 * (docs/data-model.md#retention): `attempts/<ats>/<token>/<externalId>/<startedAt>/`.
 */
export function attemptPrefix(job: JobRef, startedAt: string): string {
  return `attempts/${job.ats}/${job.companyToken.toLowerCase()}/${job.externalId}/${startedAt}`;
}

/** Every attempt of a job, for purging. */
export function attemptsPrefix(job: JobRef): string {
  return `attempts/${job.ats}/${job.companyToken.toLowerCase()}/${job.externalId}/`;
}

export function attemptFileKeys(
  job: JobRef,
  startedAt: string,
): Record<keyof AttemptArtifacts, string> {
  const prefix = attemptPrefix(job, startedAt);
  return {
    beforeSubmit: `${prefix}/before-submit.png`,
    afterSubmit: `${prefix}/after-submit.png`,
    trace: `${prefix}/trace.zip`,
  };
}

/** The object keys a revision's files are written to (docs/data-model.md#s3-layout-artifacts-bucket). */
export function revisionFileKeys(job: JobRef, rev: number): Record<keyof RevisionFiles, string> {
  const prefix = revisionPrefix(job, rev);
  return {
    resumeJson: `${prefix}/resume.json`,
    resumePdf: `${prefix}/resume.pdf`,
    coverLetterTxt: `${prefix}/cover-letter.txt`,
    coverLetterPdf: `${prefix}/cover-letter.pdf`,
    fidelityJson: `${prefix}/fidelity.json`,
  };
}
