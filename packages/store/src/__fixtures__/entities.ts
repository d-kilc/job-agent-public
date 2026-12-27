import {
  Application,
  Job,
  formHash,
  openQuestionId,
  type DiscoveryRunRecord,
  type DocumentRevision,
  type FormQuestion,
  type FormQuestions,
  type InboxEvent,
  type JobEvaluation,
  type JobId,
  type OpenQuestion,
  type SubmissionAttempt,
  type VerificationCode,
} from "@job-agent/core";

export const NOW = new Date("2026-12-15T12:00:00Z");

/** A fictional posting; override what the test is about. */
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

export function makeApplication(overrides: Partial<Application> = {}): Application {
  return Application.parse({
    jobId: "greenhouse:acme:1001",
    status: "discovered",
    history: [],
    filterReasons: [],
    fit: null,
    createdAt: "2026-12-10T00:00:00Z",
    updatedAt: "2026-12-10T00:00:00Z",
    ...overrides,
  });
}

export function makeEvaluation(jobId: JobId): JobEvaluation {
  return {
    jobId,
    title: "Senior Software Engineer",
    companyName: "Acme",
    postingUrl: "https://boards.greenhouse.io/acme/jobs/1001",
    filter: {
      passed: false,
      reasons: ["title matches none of your target roles"],
      results: [
        { rule: "title_include", passed: false, reason: "title matches none of your target roles" },
      ],
    },
    fit: null,
    policy: null,
    step: null,
    error: null,
  };
}

export function makeRun(startedAt: string): DiscoveryRunRecord {
  return {
    startedAt,
    finishedAt: startedAt,
    companies: [],
    totalJobs: 0,
    failedCompanies: 0,
    newCount: 0,
    updatedCount: 0,
    closedCount: 0,
    enqueuedCount: 0,
    pendingCount: 0,
  };
}

/** A minimal pipeline revision for the example profile's ids (profile/profile.example.yaml). */
export function makeRevision(
  jobId: JobId,
  rev: number,
  overrides: Partial<DocumentRevision> = {},
): DocumentRevision {
  const prefix = `jobs/greenhouse/acme/1001/rev-${String(rev)}`;
  return {
    jobId,
    rev,
    source: "pipeline",
    basedOn: null,
    edited: [],
    createdAt: `2026-12-15T12:0${String(rev)}:00Z`,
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
    coverLetter: null,
    answers: [
      { key: "email", value: "alex@example.com", source: "profile", sourceIds: [], ref: null },
    ],
    questionsHash: null,
    fidelity: { passed: true, attempt: 1, issueCount: 0, exaggerated: 0, unsupported: 0 },
    resumePages: 1,
    files: {
      resumeJson: `${prefix}/resume.json`,
      resumePdf: `${prefix}/resume.pdf`,
      coverLetterTxt: null,
      coverLetterPdf: null,
      fidelityJson: `${prefix}/fidelity.json`,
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

export function makeFormQuestions(
  jobId: JobId,
  questions: FormQuestion[] = [makeQuestion()],
): FormQuestions {
  return {
    jobId,
    source: "api",
    fetchedAt: NOW.toISOString(),
    hash: formHash(questions),
    questions,
  };
}

export function makeOpenQuestion(
  jobId: JobId,
  overrides: Partial<OpenQuestion> = {},
): OpenQuestion {
  const question = makeQuestion({
    key: "question_7",
    label: "Years of experience with Go",
    kind: "number",
  });
  return {
    id: openQuestionId(question),
    label: question.label,
    description: null,
    kind: question.kind,
    options: [],
    category: "custom",
    required: true,
    status: "open",
    jobIds: [jobId],
    firstJobId: jobId,
    createdAt: NOW.toISOString(),
    answeredAt: null,
    answerId: null,
    ...overrides,
  };
}

/** A runner attempt as the claim creates it; `overrides` finishes it. */
export function makeAttempt(
  jobId: JobId,
  startedAt: string,
  overrides: Partial<SubmissionAttempt> = {},
): SubmissionAttempt {
  return {
    jobId,
    startedAt,
    owner: "runner-1",
    revision: 1,
    finishedAt: null,
    outcome: null,
    reason: null,
    fieldKeys: [],
    evidence: null,
    artifacts: { beforeSubmit: null, afterSubmit: null, trace: null },
    ...overrides,
  };
}

/** A classified inbound email; fictional sender and text only (invariant 5). */
export function makeInboxEvent(overrides: Partial<InboxEvent> = {}): InboxEvent {
  return {
    id: "msg-1",
    receivedAt: "2026-12-15T12:00:00.000Z",
    sentAt: null,
    fromAddress: "no-reply@us.greenhouse-mail.io",
    fromName: "Acme",
    subject: "Thank you for applying to Acme",
    excerpt: "Thank you for applying to Acme.",
    kind: "confirmation",
    classifiedBy: "rules",
    rule: "confirmation:thank-you-for-applying",
    ats: "greenhouse",
    companyHint: "Acme",
    titleHint: null,
    jobId: null,
    matchedBy: "none",
    candidates: [],
    action: { type: "none", why: "unmatched" },
    llm: null,
    dismissedAt: null,
    linkedAt: null,
    ...overrides,
  };
}

export function makeVerificationCode(overrides: Partial<VerificationCode> = {}): VerificationCode {
  return {
    messageId: "msg-code",
    receivedAt: "2026-12-15T12:00:00.000Z",
    code: "A1B2C3D4",
    ats: "greenhouse",
    companyHint: "Acme",
    jobId: null,
    ...overrides,
  };
}
