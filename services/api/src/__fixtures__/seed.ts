import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Job,
  formHash,
  openQuestionId,
  type Application,
  type ApplicationStatus,
  type DocumentRevision,
  type FormQuestion,
} from "@job-agent/core";
import { savePosting } from "@job-agent/pipeline";
import { configKey, revisionFileKeys, type Store } from "@job-agent/store";

const ROOT = join(import.meta.dirname, "../../../..");

export const NOW = new Date("2026-12-15T12:00:00Z");

/** The committed, fictional example files (never the owner's real profile). */
export function exampleYaml(name: "profile" | "preferences" | "answers"): string {
  return readFileSync(join(ROOT, "profile", `${name}.example.yaml`), "utf8");
}

export async function seedConfig(store: Store): Promise<void> {
  await store.objects.put(configKey("profile"), exampleYaml("profile"));
  await store.objects.put(configKey("preferences"), exampleYaml("preferences"));
  await store.objects.put(configKey("answers"), exampleYaml("answers"));
  await store.objects.put(configKey("companies"), "version: 1\ncompanies: []\n");
}

export function makeJob(overrides: Partial<Job> = {}): Job {
  const externalId = overrides.externalId ?? "1001";
  const companyToken = overrides.companyToken ?? "acme";
  const ats = overrides.ats ?? "greenhouse";
  return Job.parse({
    id: `${ats}:${companyToken}:${externalId}`,
    ats,
    companyToken,
    companyName: "Acme",
    externalId,
    title: "Senior Software Engineer",
    locations: ["Remote - US"],
    workplaceType: "remote",
    employmentType: "full_time",
    department: "Engineering",
    postingUrl: `https://boards.greenhouse.io/${companyToken}/jobs/${externalId}`,
    applyUrl: `https://boards.greenhouse.io/${companyToken}/jobs/${externalId}#app`,
    descriptionText: "Build payment systems in TypeScript.",
    descriptionHtml: "<p>Build payment systems in TypeScript.</p>",
    compensation: null,
    postedAt: "2026-12-01T00:00:00Z",
    contentHash: "hash-1",
    firstSeenAt: "2026-12-10T00:00:00Z",
    lastSeenAt: "2026-12-10T00:00:00Z",
    ...overrides,
  });
}

/** A job as the pipeline leaves it: record, posting and an application in `status`. */
export async function seedJob(
  store: Store,
  status: ApplicationStatus,
  overrides: Partial<Job> & { updatedAt?: string; filterReasons?: string[] } = {},
): Promise<{ job: Job; application: Application }> {
  const { updatedAt, filterReasons, ...jobOverrides } = overrides;
  const job = makeJob(jobOverrides);
  await store.jobs.create(job);
  await savePosting(store, job);
  const application: Application = {
    jobId: job.id,
    status,
    history: [],
    filterReasons: filterReasons ?? [],
    revisions: 0,
    approvedRevision: null,
    feedback: null,
    openQuestionIds: [],
    lease: null,
    fit: null,
    createdAt: "2026-12-10T00:00:00Z",
    updatedAt: updatedAt ?? "2026-12-10T00:00:00Z",
  };
  await store.applications.create(application);
  return { job, application };
}

export function makeQuestion(overrides: Partial<FormQuestion> = {}): FormQuestion {
  return {
    key: "question_1",
    label: "Why Acme?",
    description: null,
    required: true,
    kind: "textarea",
    options: [],
    category: "custom",
    maxLength: null,
    ...overrides,
  };
}

/** A revision for the example profile's ids (profile/profile.example.yaml). */
export function makeRevision(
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
    createdAt: `2026-12-15T11:0${String(rev)}:00Z`,
    resume: {
      summary: { text: "Backend engineer.", sourceIds: ["summary-platform"] },
      experience: [
        {
          experienceId: "acme-payments",
          bullets: [{ text: "Led the ledger rewrite.", sourceIds: ["acme-ledger-rewrite"] }],
        },
      ],
      projects: [],
      skills: [{ name: "Languages", skills: ["TypeScript"] }],
      educationIds: ["edu-state"],
      requirementsAddressed: ["TypeScript"],
    },
    coverLetter: { paragraphs: [{ text: "I would like to join Acme.", sourceIds: [] }] },
    answers: [
      {
        key: "cover_letter_text",
        value: "I would like to join Acme.",
        source: "llm",
        sourceIds: [],
        ref: null,
      },
      { key: "question_1", value: "Because payments.", source: "llm", sourceIds: [], ref: null },
    ],
    questionsHash: null,
    fidelity: { passed: true, attempt: 1, issueCount: 0, exaggerated: 0, unsupported: 0 },
    resumePages: 1,
    files: {
      resumeJson: keys.resumeJson,
      resumePdf: keys.resumePdf,
      coverLetterTxt: keys.coverLetterTxt,
      coverLetterPdf: keys.coverLetterPdf,
      fidelityJson: keys.fidelityJson,
    },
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

/** A job the tailor stage finished: `ready_for_review` with one revision and its form questions. */
export async function seedReview(
  store: Store,
  options: { status?: ApplicationStatus; openQuestion?: boolean; revisions?: number } = {},
): Promise<{ job: Job; application: Application; revision: DocumentRevision; openId: string }> {
  const revisions = options.revisions ?? 1;
  const { job, application: created } = await seedJob(store, options.status ?? "ready_for_review");
  const questions: FormQuestion[] = [
    makeQuestion({
      key: "cover_letter_text",
      label: "Cover Letter",
      kind: "textarea",
      category: "cover_letter",
      required: false,
    }),
    makeQuestion(),
    makeQuestion({
      key: "question_2",
      label: "Are you willing to relocate?",
      kind: "select",
      options: [
        { label: "Yes", value: "yes" },
        { label: "No", value: "no" },
      ],
    }),
  ];
  await store.formQuestions.put({
    jobId: job.id,
    source: "api",
    fetchedAt: NOW.toISOString(),
    hash: formHash(questions),
    questions,
  });
  const open = questions[2];
  if (open === undefined) throw new Error("unreachable");
  const openId = openQuestionId(open);
  let revision = makeRevision(job, 1);
  for (let rev = 1; rev <= revisions; rev++) {
    revision = makeRevision(job, rev, {
      answers: [
        ...makeRevision(job, rev).answers,
        options.openQuestion === true
          ? { key: "question_2", value: null, source: "open", sourceIds: [], ref: openId }
          : { key: "question_2", value: "yes", source: "bank", sourceIds: ["relocate"], ref: null },
      ],
    });
    await store.revisions.put(revision);
  }
  if (options.openQuestion === true) {
    await store.openQuestions.ask({
      id: openId,
      label: open.label,
      description: null,
      kind: open.kind,
      options: open.options,
      category: open.category,
      required: open.required,
      status: "open",
      jobIds: [job.id],
      firstJobId: job.id,
      createdAt: NOW.toISOString(),
      answeredAt: null,
      answerId: null,
    });
  }
  const application: Application = {
    ...created,
    revisions,
    openQuestionIds: options.openQuestion === true ? [openId] : [],
  };
  await store.applications.save(application, created.status, 0);
  return { job, application, revision, openId };
}
