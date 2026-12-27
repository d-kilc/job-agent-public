import {
  COUNTED_STATUSES,
  Job,
  SearchPreferences,
  attemptMayHaveSubmitted,
  answerFromOpenQuestion,
  coverLetterFromText,
  coverLetterText,
  formHash,
  openQuestionId,
  parseConfigFile,
  toJobRecord,
  transition,
  type AnswerValue,
  type Application,
  type ApplicationStatus,
  type DocumentRevision,
  type FidelityReport,
  type FormQuestion,
  type FormQuestions,
  type InboxEvent,
  type OpenQuestion,
  type PreferencesResponse,
  type Profile,
  type ProposedAnswer,
  type Settings,
  type SubmissionAttempt,
} from "@job-agent/core";
import profileYaml from "../../../../profile/profile.example.yaml?raw";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router";
import { ApiRequestError, type ApiClient } from "../api/client.ts";
import { ApiContext } from "../api/context.ts";
import { routes } from "../routes.tsx";
import { SessionContext, type Session } from "../session.ts";

export const NOW = "2026-12-15T12:00:00Z";

/** Fictional data only (invariant 5). */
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
    descriptionHtml: "<p>Build payment systems in <b>TypeScript</b>.</p>",
    compensation: null,
    postedAt: "2026-12-01T00:00:00Z",
    contentHash: "hash-1",
    firstSeenAt: "2026-12-10T00:00:00Z",
    lastSeenAt: "2026-12-10T00:00:00Z",
    ...overrides,
  });
}

export function makeApplication(
  jobId: string,
  status: ApplicationStatus,
  overrides: Partial<Application> = {},
): Application {
  return {
    jobId,
    status,
    history: [{ from: "discovered", to: status, at: "2026-12-10T01:00:00Z", actor: "system" }],
    filterReasons: [],
    revisions: 0,
    approvedRevision: null,
    feedback: null,
    openQuestionIds: [],
    lease: null,
    fit: null,
    createdAt: "2026-12-10T00:00:00Z",
    updatedAt: "2026-12-10T01:00:00Z",
    ...overrides,
  };
}

/** The committed fictional profile (invariant 5). */
export const EXAMPLE_PROFILE: Profile = (() => {
  const parsed = parseConfigFile("profile", profileYaml);
  if (!parsed.ok) throw new Error(parsed.issues.join("; "));
  return parsed.value;
})();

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

export function makeFormQuestions(jobId: string, questions: FormQuestion[]): FormQuestions {
  return { jobId, source: "api", fetchedAt: NOW, hash: formHash(questions), questions };
}

export function makeOpenQuestion(
  question: FormQuestion,
  jobIds: string[],
  overrides: Partial<OpenQuestion> = {},
): OpenQuestion {
  const first = jobIds[0];
  if (first === undefined) throw new Error("an open question needs a job");
  return {
    id: openQuestionId(question),
    label: question.label,
    description: question.description,
    kind: question.kind,
    options: question.options,
    category: question.category,
    required: question.required,
    status: "open",
    jobIds,
    firstJobId: first,
    createdAt: NOW,
    answeredAt: null,
    answerId: null,
    ...overrides,
  };
}

/** A pipeline revision citing the example profile's ids. */
export function makeRevision(
  jobId: string,
  rev: number,
  overrides: Partial<DocumentRevision> = {},
): DocumentRevision {
  const prefix = `jobs/greenhouse/acme/${jobId.split(":")[2] ?? "1001"}/rev-${String(rev)}`;
  return {
    jobId,
    rev,
    source: "pipeline",
    basedOn: null,
    edited: [],
    createdAt: `2026-12-15T11:0${String(rev)}:00Z`,
    resume: {
      summary: {
        text: "Backend engineer who ships payment systems.",
        sourceIds: ["summary-platform"],
      },
      experience: [
        {
          experienceId: "acme-payments",
          bullets: [
            {
              text: "Led the ledger rewrite to 99.99% uptime.",
              sourceIds: ["acme-ledger-rewrite"],
            },
          ],
        },
      ],
      projects: [],
      skills: [{ name: "Languages", skills: ["TypeScript"] }],
      educationIds: ["edu-state"],
      requirementsAddressed: ["TypeScript", "payments"],
    },
    coverLetter: {
      paragraphs: [
        { text: "I would like to join Acme.", sourceIds: [] },
        { text: "At Acme Payments I led the ledger rewrite.", sourceIds: ["acme-ledger-rewrite"] },
      ],
    },
    answers: [
      {
        key: "cover_letter_text",
        value: "I would like to join Acme.\n\nAt Acme Payments I led the ledger rewrite.",
        source: "llm",
        sourceIds: ["acme-ledger-rewrite"],
        ref: null,
      },
      {
        key: "question_1",
        value: "Because of the payments work.",
        source: "llm",
        sourceIds: ["acme-ledger-rewrite"],
        ref: null,
      },
    ],
    questionsHash: null,
    fidelity: { passed: true, attempt: 1, issueCount: 0, exaggerated: 0, unsupported: 0 },
    resumePages: 1,
    files: {
      resumeJson: `${prefix}/resume.json`,
      resumePdf: `${prefix}/resume.pdf`,
      coverLetterTxt: `${prefix}/cover-letter.txt`,
      coverLetterPdf: `${prefix}/cover-letter.pdf`,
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

export const EXAMPLE_PREFERENCES: SearchPreferences = SearchPreferences.parse({
  version: 1,
  roles: { titles: ["software engineer"], excludeTitleKeywords: ["intern"], seniority: ["senior"] },
  locations: { remote: "preferred", remoteRegions: ["US"], cities: ["Denver, CO"] },
  compensation: { minBaseSalary: 150000, currency: "USD" },
  workAuthorization: { authorizedCountries: ["US"], requiresSponsorship: false },
  scoring: { minScoreToTailor: 70, guidance: ["Prefer product companies."] },
});

export function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    flags: { pipelineEnabled: true, submissionsEnabled: false, updatedAt: null },
    spend: { day: "2026-12-15", costUsd: 0.42, calls: 7, budgetUsd: 5, usedPercent: 8.4 },
    autonomy: {
      mode: "review_all",
      autoSubmitMinScore: 85,
      dailySubmissionCap: 10,
      perCompanyCapPer30Days: 2,
    },
    submissionsToday: 0,
    runner: { lastHeartbeatAt: null, lastClaimAt: null, runnerVersion: null },
    config: {
      profile: { etag: '"p1"' },
      preferences: { etag: '"q1"' },
      answers: { etag: '"a1"' },
      companies: null,
    },
    discovery: null,
    ...overrides,
  };
}

export interface FakeApiState {
  jobs: Job[];
  applications: Map<string, Application>;
  revisions: Map<string, DocumentRevision[]>;
  questions: Map<string, FormQuestions>;
  openQuestions: OpenQuestion[];
  attempts: Map<string, SubmissionAttempt[]>;
  fidelityReports: Map<string, FidelityReport>;
  profile: Profile;
  settings: Settings;
  preferences: PreferencesResponse;
  emails: InboxEvent[];
  calls: string[];
}

/** An in-memory `ApiClient` with the handler's rules (status transitions, ETag precondition, review rules). */
export function createFakeApi(seed: {
  jobs?: { job: Job; application: Application | null }[];
  revisions?: DocumentRevision[];
  questions?: FormQuestions[];
  openQuestions?: OpenQuestion[];
  attempts?: SubmissionAttempt[];
  emails?: InboxEvent[];
  /** By job id, for the latest generated revision. */
  fidelityReports?: Record<string, FidelityReport>;
  settings?: Settings;
  preferences?: PreferencesResponse;
}): ApiClient & { state: FakeApiState } {
  const state: FakeApiState = {
    jobs: (seed.jobs ?? []).map((entry) => entry.job),
    applications: new Map(
      (seed.jobs ?? []).flatMap((entry) =>
        entry.application === null ? [] : [[entry.job.id, entry.application] as const],
      ),
    ),
    revisions: new Map(),
    questions: new Map((seed.questions ?? []).map((q) => [q.jobId, q])),
    openQuestions: [...(seed.openQuestions ?? [])],
    attempts: new Map(),
    fidelityReports: new Map(Object.entries(seed.fidelityReports ?? {})),
    emails: [...(seed.emails ?? [])],
    profile: EXAMPLE_PROFILE,
    settings: seed.settings ?? makeSettings(),
    preferences: seed.preferences ?? { preferences: EXAMPLE_PREFERENCES, etag: '"q1"' },
    calls: [],
  };

  for (const attempt of seed.attempts ?? []) {
    state.attempts.set(attempt.jobId, [...(state.attempts.get(attempt.jobId) ?? []), attempt]);
  }
  for (const revision of seed.revisions ?? []) {
    state.revisions.set(revision.jobId, [...(state.revisions.get(revision.jobId) ?? []), revision]);
  }
  const application = (jobId: string): Application => {
    const found = state.applications.get(jobId);
    if (found === undefined) throw new ApiRequestError(404, "not_found", "No such application");
    return found;
  };
  const latestRevision = (jobId: string): DocumentRevision | null =>
    state.revisions.get(jobId)?.at(-1) ?? null;
  const conflict = (message: string) => new ApiRequestError(409, "conflict", message);
  /** A user revision copied from the latest one, as the API appends it. */
  const appendUserRevision = (
    jobId: string,
    edit: Partial<Pick<DocumentRevision, "coverLetter" | "answers" | "edited" | "files">>,
  ) => {
    const app = application(jobId);
    if (app.status !== "ready_for_review" && app.status !== "needs_attention") {
      throw conflict(`refused: status_${app.status}`);
    }
    const latest = latestRevision(jobId);
    if (latest === null) throw conflict("nothing has been generated for this application yet");
    const revision: DocumentRevision = {
      ...latest,
      ...edit,
      rev: latest.rev + 1,
      source: "user",
      basedOn: latest.rev,
      createdAt: NOW,
      steps: {},
      feedback: null,
    };
    state.revisions.set(jobId, [...(state.revisions.get(jobId) ?? []), revision]);
    const next: Application = {
      ...app,
      revisions: revision.rev,
      openQuestionIds: revision.answers
        .filter((a) => a.source === "open" && a.ref !== null)
        .map((a) => a.ref ?? ""),
      updatedAt: NOW,
    };
    state.applications.set(jobId, next);
    return { application: next, revision };
  };
  const move = (jobId: string, to: ApplicationStatus, reason?: string) => {
    const current = application(jobId);
    try {
      const next = transition(current, to, { at: NOW, actor: "user", reason });
      state.applications.set(jobId, next);
      return { application: next };
    } catch (error) {
      throw new ApiRequestError(409, "conflict", (error as Error).message);
    }
  };
  const client: ApiClient = {
    listJobs: (query) => {
      state.calls.push(`listJobs ${JSON.stringify(query)}`);
      const items = state.jobs
        .filter((job) => query.company === undefined || job.companyToken === query.company)
        .map((job) => ({
          job: toJobRecord(job),
          application: state.applications.get(job.id) ?? null,
        }))
        .filter((item) => query.status === undefined || item.application?.status === query.status);
      return Promise.resolve({ items, nextCursor: null });
    },
    promoteJob: (jobId) => {
      state.calls.push(`promoteJob ${jobId}`);
      return Promise.resolve(move(jobId, "tailoring", "promoted"));
    },
    listApplications: (query) => {
      state.calls.push(`listApplications ${JSON.stringify(query)}`);
      const items = [...state.applications.values()]
        .filter((app) => app.status === query.status)
        .map((app) => {
          const job = state.jobs.find((j) => j.id === app.jobId);
          return {
            application: app,
            job: job === undefined ? null : toJobRecord(job),
            revision: latestRevision(app.jobId),
          };
        });
      return Promise.resolve({ items, nextCursor: null });
    },
    getApplication: (jobId) => {
      const app = application(jobId);
      const job = state.jobs.find((j) => j.id === jobId);
      if (job === undefined) throw new ApiRequestError(404, "not_found", "No such job");
      return Promise.resolve({
        job: toJobRecord(job),
        posting: job,
        application: app,
        evaluation: null,
        revisions: state.revisions.get(jobId) ?? [],
        fidelityReport: state.fidelityReports.get(jobId) ?? null,
        questions: state.questions.get(jobId) ?? null,
        openQuestions: state.openQuestions.filter((q) => app.openQuestionIds.includes(q.id)),
        attempts: state.attempts.get(jobId) ?? [],
        emails: state.emails.filter((e) => e.jobId === jobId),
      });
    },
    applicationCounts: () => {
      const all = [...state.applications.values()];
      return Promise.resolve({
        counts: Object.fromEntries(
          COUNTED_STATUSES.map((s) => [s, all.filter((app) => app.status === s).length]),
        ),
      });
    },
    skipApplication: (jobId, body) => Promise.resolve(move(jobId, "skipped", body.reason)),
    setStatus: (jobId, body) => Promise.resolve(move(jobId, body.to, body.reason)),
    approve: (jobId, body) => {
      state.calls.push(`approve ${jobId} ${String(body.revision)}`);
      const app = application(jobId);
      if (app.revisions === 0)
        throw conflict("nothing has been generated for this application yet");
      if (body.revision !== app.revisions)
        throw conflict("a newer revision exists; reload and review it");
      if (app.openQuestionIds.length > 0) throw conflict("answer the open questions first");
      const lastAttempt = (state.attempts.get(jobId) ?? []).at(-1);
      if (
        lastAttempt !== undefined &&
        attemptMayHaveSubmitted(lastAttempt) &&
        !body.confirmNotSubmitted
      ) {
        throw conflict("the last runner attempt may have sent the form");
      }
      const moved = move(jobId, "approved");
      const next = { ...moved.application, approvedRevision: body.revision };
      state.applications.set(jobId, next);
      return Promise.resolve({ application: next });
    },
    appliedByHand: (jobId, body) => {
      state.calls.push(`appliedByHand ${jobId} ${String(body.revision)}`);
      const app = application(jobId);
      if (app.revisions === 0)
        throw conflict("nothing has been generated for this application yet");
      if (body.revision !== app.revisions)
        throw conflict("a newer revision exists; reload and review it");
      if (app.openQuestionIds.length > 0) throw conflict("answer the open questions first");
      const approved = {
        ...(app.status === "approved" ? app : move(jobId, "approved").application),
        approvedRevision: body.revision,
      };
      state.applications.set(jobId, approved);
      return Promise.resolve(move(jobId, "submitted", "applied by hand (assisted mode)"));
    },
    regenerate: (jobId, body) => {
      state.calls.push(`regenerate ${jobId} ${body.feedback}`);
      const moved = move(jobId, "tailoring", "regenerate");
      const next = { ...moved.application, feedback: body.feedback };
      state.applications.set(jobId, next);
      return Promise.resolve({ application: next });
    },
    putCoverLetter: (jobId, body) => {
      state.calls.push(`putCoverLetter ${jobId}`);
      const latest = latestRevision(jobId);
      const letter = coverLetterFromText(body.text);
      const plain = coverLetterText(letter);
      const questions = state.questions.get(jobId)?.questions ?? [];
      const answers: ProposedAnswer[] = (latest?.answers ?? []).map((answer) => {
        const question = questions.find((q) => q.key === answer.key);
        if (question?.category !== "cover_letter" || question.kind === "file") return answer;
        return { ...answer, value: plain, source: "user", sourceIds: [], ref: null };
      });
      const rev = (latest?.rev ?? 0) + 1;
      const prefix = `jobs/greenhouse/acme/${jobId.split(":")[2] ?? "1001"}/rev-${String(rev)}`;
      return Promise.resolve(
        appendUserRevision(jobId, {
          coverLetter: letter,
          answers,
          edited: ["cover_letter", "answers"],
          files: {
            ...(latest?.files ?? {
              resumeJson: "",
              resumePdf: null,
              coverLetterTxt: null,
              coverLetterPdf: null,
              fidelityJson: null,
            }),
            coverLetterTxt: `${prefix}/cover-letter.txt`,
            coverLetterPdf: `${prefix}/cover-letter.pdf`,
          },
        }),
      );
    },
    putAnswers: (jobId, body) => {
      state.calls.push(`putAnswers ${jobId} ${JSON.stringify(body.answers)}`);
      const questions = state.questions.get(jobId)?.questions ?? [];
      const problems: string[] = [];
      for (const edit of body.answers) {
        const question = questions.find((q) => q.key === edit.key);
        if (question === undefined) problems.push(`${edit.key}: not a question on this form`);
        else if (
          question.options.length > 0 &&
          typeof edit.value === "string" &&
          !question.options.some((o) => o.value === edit.value)
        ) {
          problems.push(`${edit.key}: not one of the options`);
        }
      }
      if (problems.length > 0) {
        throw new ApiRequestError(400, "bad_request", `invalid answers: ${problems.join("; ")}`);
      }
      const values = new Map<string, AnswerValue>(body.answers.map((a) => [a.key, a.value]));
      const latest = latestRevision(jobId);
      const answers: ProposedAnswer[] = (latest?.answers ?? []).map((answer) =>
        values.has(answer.key)
          ? {
              ...answer,
              value: values.get(answer.key) ?? null,
              source: "user",
              sourceIds: [],
              ref: null,
            }
          : answer,
      );
      return Promise.resolve(appendUserRevision(jobId, { answers, edited: ["answers"] }));
    },
    getRevision: (jobId, rev) => {
      const revision = state.revisions.get(jobId)?.find((r) => r.rev === rev);
      if (revision === undefined) throw new ApiRequestError(404, "not_found", "revision not found");
      return Promise.resolve({ revision });
    },
    getProfile: () => Promise.resolve({ profile: state.profile }),
    listQuestions: (status) => {
      state.calls.push(`listQuestions ${status}`);
      return Promise.resolve({ items: state.openQuestions.filter((q) => q.status === status) });
    },
    answerQuestion: (id, body) => {
      state.calls.push(`answerQuestion ${id} ${body.answer}`);
      const index = state.openQuestions.findIndex((q) => q.id === id);
      const question = state.openQuestions[index];
      if (question === undefined) throw new ApiRequestError(404, "not_found", "question not found");
      if (question.status === "answered") throw conflict("this question was already answered");
      const answer = answerFromOpenQuestion(question, body.answer);
      const answered: OpenQuestion = {
        ...question,
        status: "answered",
        answeredAt: NOW,
        answerId: answer.id,
      };
      state.openQuestions[index] = answered;
      const reansweredJobIds: string[] = [];
      for (const jobId of question.jobIds) {
        const latest = latestRevision(jobId);
        if (!latest?.answers.some((a) => a.source === "open" && a.ref === id)) continue;
        const answers: ProposedAnswer[] = latest.answers.map((a) =>
          a.source === "open" && a.ref === id
            ? { ...a, value: body.answer, source: "bank", sourceIds: [], ref: answer.id }
            : a,
        );
        appendUserRevision(jobId, { answers, edited: ["answers"] });
        reansweredJobIds.push(jobId);
      }
      return Promise.resolve({ question: answered, answer, reansweredJobIds });
    },
    artifactUrl: (key, disposition = "inline") =>
      Promise.resolve({ url: `https://example.com/${key}?${disposition}`, expiresAt: NOW }),
    getSettings: () => Promise.resolve(state.settings),
    patchFlags: (patch) => {
      state.calls.push(`patchFlags ${JSON.stringify(patch)}`);
      state.settings = {
        ...state.settings,
        flags: { ...state.settings.flags, ...patch, updatedAt: NOW },
      };
      return Promise.resolve({ flags: state.settings.flags });
    },
    getPreferences: () => Promise.resolve(state.preferences),
    putPreferences: (body) => {
      state.calls.push(`putPreferences ${body.etag}`);
      if (body.etag !== state.preferences.etag) {
        throw new ApiRequestError(409, "conflict", "preferences.yaml changed since it was read");
      }
      state.preferences = { preferences: body.preferences, etag: `"${String(Date.now())}"` };
      return Promise.resolve(state.preferences);
    },
    listInbox: (placement) => {
      state.calls.push(`listInbox ${placement}`);
      const items = state.emails.filter(
        (e) => e.jobId === null && (placement === "dismissed") === (e.dismissedAt !== null),
      );
      return Promise.resolve({ items });
    },
    linkEmail: (id, body) => {
      state.calls.push(`linkEmail ${id} ${body.jobId}`);
      const index = state.emails.findIndex((e) => e.id === id);
      const email = state.emails[index];
      if (email === undefined) throw new ApiRequestError(404, "not_found", "email not found");
      if (email.jobId !== null) throw conflict("the email was already linked or dismissed; reload");
      application(body.jobId);
      const event: InboxEvent = {
        ...email,
        jobId: body.jobId,
        matchedBy: "user",
        linkedAt: NOW,
        dismissedAt: null,
      };
      state.emails[index] = event;
      return Promise.resolve({ event });
    },
    dismissEmail: (id) => {
      state.calls.push(`dismissEmail ${id}`);
      const index = state.emails.findIndex((e) => e.id === id);
      const email = state.emails[index];
      if (email === undefined) throw new ApiRequestError(404, "not_found", "email not found");
      const event: InboxEvent = { ...email, dismissedAt: NOW };
      state.emails[index] = event;
      return Promise.resolve({ event });
    },
  };
  return { ...client, state };
}

/** A classified email, fictional sender and text (invariant 5). */
export function makeEmail(overrides: Partial<InboxEvent> = {}): InboxEvent {
  return {
    id: "ses-1",
    receivedAt: "2026-12-15T11:00:00Z",
    sentAt: null,
    fromAddress: "no-reply@us.greenhouse-mail.io",
    fromName: "Acme",
    subject: "Your application to Acme",
    excerpt: "Hi Alex,\n\nUnfortunately, we won't be moving forward with your application.",
    kind: "rejection",
    classifiedBy: "rules",
    rule: "rejection:not-move-forward",
    ats: "greenhouse",
    companyHint: "Acme",
    titleHint: null,
    jobId: null,
    matchedBy: "none",
    candidates: [],
    action: { type: "none", why: "no application matched" },
    llm: null,
    dismissedAt: null,
    linkedAt: null,
    ...overrides,
  };
}

export const TEST_SESSION: Session = { email: "owner@example.com", signOut: () => undefined };

/** Renders the real routes at `path` against `api`, signed in as the fictional owner. */
export function renderApp(path: string, api: ApiClient, session: Session = TEST_SESSION) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <SessionContext value={session}>
      <ApiContext value={api}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </ApiContext>
    </SessionContext>,
  );
  return router;
}
