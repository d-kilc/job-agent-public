import {
  formHash,
  makeJobId,
  type Application,
  type ApplicationStatus,
  type ConfigFile,
  type DocumentRevision,
  type FormQuestion,
  type Job,
  type SearchPreferences,
} from "@job-agent/core";
import { revisionFileKeys, type ConfigLoader, type Store } from "@job-agent/store";
import type { ArtifactSigner } from "../runner/claim.ts";
import { makeJob, makePreferences, NOW } from "./job.ts";

/** A config loader over in-memory files (the runner tests never read S3). */
export function localConfig(preferences: SearchPreferences = makePreferences()): ConfigLoader {
  return {
    load: <K extends keyof ConfigFile>(kind: K) => {
      if (kind !== "preferences") throw new Error(`unexpected config load: ${kind}`);
      return Promise.resolve({ value: preferences as ConfigFile[K], etag: "local" });
    },
  };
}

/** Records every URL it signs; the URLs name the key, so tests can assert on them. */
export function fakeSigner(): ArtifactSigner & { signed: { kind: "get" | "put"; key: string }[] } {
  const signed: { kind: "get" | "put"; key: string }[] = [];
  return {
    signed,
    getUrl: (key) => {
      signed.push({ kind: "get", key });
      return Promise.resolve(`https://bucket.s3.amazonaws.com/${key}?get`);
    },
    putUrl: (key) => {
      signed.push({ kind: "put", key });
      return Promise.resolve(`https://bucket.s3.amazonaws.com/${key}?put`);
    },
  };
}

export const RUNNER_QUESTIONS: FormQuestion[] = [
  {
    key: "first_name",
    label: "First Name",
    description: null,
    required: true,
    kind: "text",
    options: [],
    category: "standard",
    maxLength: null,
  },
  {
    key: "resume",
    label: "Resume/CV",
    description: null,
    required: true,
    kind: "file",
    options: [],
    category: "resume",
    maxLength: null,
  },
  {
    key: "question_1",
    label: "Are you willing to relocate?",
    description: null,
    required: true,
    kind: "select",
    options: [
      { label: "Yes", value: "yes" },
      { label: "No", value: "no" },
    ],
    category: "custom",
    maxLength: null,
  },
  {
    key: "question_2",
    label: "Anything else?",
    description: null,
    required: false,
    kind: "textarea",
    options: [],
    category: "custom",
    maxLength: null,
  },
];

export function runnerRevision(
  job: Job,
  rev: number,
  overrides: Partial<DocumentRevision> = {},
): DocumentRevision {
  const keys = revisionFileKeys(job, rev);
  return {
    jobId: job.id,
    rev,
    source: "pipeline",
    basedOn: null,
    edited: [],
    createdAt: NOW.toISOString(),
    resume: {
      summary: null,
      experience: [],
      projects: [],
      skills: [],
      educationIds: [],
      requirementsAddressed: [],
    },
    coverLetter: null,
    answers: [
      { key: "first_name", value: "Jordan", source: "profile", sourceIds: [], ref: null },
      { key: "resume", value: "resume", source: "document", sourceIds: [], ref: null },
      { key: "question_1", value: "no", source: "bank", sourceIds: [], ref: "relocation" },
      { key: "question_2", value: null, source: "blank", sourceIds: [], ref: null },
    ],
    questionsHash: formHash(RUNNER_QUESTIONS),
    fidelity: { passed: true, attempt: 1, issueCount: 0, exaggerated: 0, unsupported: 0 },
    resumePages: 1,
    files: { ...keys, coverLetterTxt: null, coverLetterPdf: null },
    steps: {},
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      costUsd: 0,
    },
    feedback: null,
    ...overrides,
  };
}

/** A job the pipeline finished and you approved: record, revision 1, questions, application. */
export async function seedApproved(
  store: Store,
  options: {
    job?: Partial<Job>;
    status?: ApplicationStatus;
    updatedAt?: string;
    questions?: FormQuestion[] | null;
    application?: Partial<Application>;
  } = {},
): Promise<{ job: Job; application: Application; revision: DocumentRevision }> {
  const base = makeJob(options.job);
  const job: Job = { ...base, id: makeJobId(base.ats, base.companyToken, base.externalId) };
  await store.jobs.create(job);
  const revision = runnerRevision(job, 1);
  await store.revisions.put(revision);
  if (options.questions !== null) {
    const questions = options.questions ?? RUNNER_QUESTIONS;
    await store.formQuestions.put({
      jobId: job.id,
      source: "api",
      fetchedAt: NOW.toISOString(),
      hash: formHash(questions),
      questions,
    });
  }
  const status = options.status ?? "approved";
  const application: Application = {
    jobId: job.id,
    status,
    history: [{ from: "ready_for_review", to: status, at: NOW.toISOString(), actor: "user" }],
    filterReasons: [],
    fit: null,
    revisions: 1,
    approvedRevision: status === "approved" ? 1 : null,
    feedback: null,
    openQuestionIds: [],
    lease: null,
    createdAt: "2026-12-10T00:00:00Z",
    updatedAt: options.updatedAt ?? NOW.toISOString(),
    ...options.application,
  };
  await store.applications.create(application);
  return { job, application, revision };
}
