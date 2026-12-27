import {
  documentProfile,
  type CoverLetter,
  type FormQuestion,
  type Job,
  type JudgedLine,
  type LlmStepResult,
  type TailoredResume,
} from "@job-agent/core";
import { LlmOutputError, LlmRefusalError, type DraftedAnswers } from "@job-agent/llm";
import { createMemoryStore, questionsKey, type Store } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { NOW, makeJob, makePreferences } from "../__fixtures__/job.ts";
import { exampleAnswers, exampleProfile } from "../__fixtures__/profile.ts";
import { checkCoverLetter, checkResume } from "../fidelity/checks.ts";
import { recordingLogger } from "../log.ts";
import { savePosting } from "./posting.ts";
import {
  FIDELITY_FAILED_REASON,
  TailorFailedError,
  capBulletsPerRole,
  dropLeastImportantBullet,
  renderToFit,
  runTailor,
  wantsCoverLetter,
  type TailorStageDeps,
  type TailorSteps,
} from "./tailor.ts";

const profile = exampleProfile();
const bank = exampleAnswers();
const JOB_ID = "greenhouse:acme:1001";

function step<T>(output: T, costUsd = 0.1): LlmStepResult<T> {
  return {
    output,
    model: "fake-model",
    promptVersion: "test/v1",
    usage: {
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      costUsd,
    },
    attempts: 1,
    durationMs: 10,
  };
}

const goodResume: TailoredResume = {
  summary: { text: "Backend engineer building payment systems.", sourceIds: ["summary-platform"] },
  experience: [
    {
      experienceId: "acme-payments",
      bullets: [
        {
          text: "Led the ledger rewrite, p99 from 900ms to 120ms.",
          sourceIds: ["acme-ledger-rewrite"],
        },
        { text: "Added idempotency keys.", sourceIds: ["acme-idempotency"] },
      ],
    },
    {
      experienceId: "initech",
      bullets: [
        { text: "Built CI.", sourceIds: ["initech-ci"] },
        { text: "Migrated to AWS.", sourceIds: ["initech-aws-migration"] },
      ],
    },
  ],
  projects: [],
  skills: [{ name: "Languages", skills: ["TypeScript"] }],
  educationIds: ["edu-state"],
  requirementsAddressed: ["TypeScript"],
};

/** A resume that invents a number: the deterministic checks reject it. */
const inflatedResume: TailoredResume = {
  ...goodResume,
  experience: [
    {
      experienceId: "acme-payments",
      bullets: [
        {
          text: "Led the ledger rewrite, p99 from 900ms to 50ms.",
          sourceIds: ["acme-ledger-rewrite"],
        },
        { text: "Added idempotency keys.", sourceIds: ["acme-idempotency"] },
      ],
    },
    ...goodResume.experience.slice(1),
  ],
};

const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");
const goodLetter: CoverLetter = {
  paragraphs: [
    { text: `Acme's ledger work is why I'm applying. ${words(80)}`, sourceIds: [] },
    {
      text: `At Acme Payments I led the ledger rewrite. ${words(80)}`,
      sourceIds: ["acme-ledger-rewrite"],
    },
  ],
};

function question(overrides: Partial<FormQuestion>): FormQuestion {
  return {
    key: "q",
    label: "Question",
    description: null,
    required: false,
    kind: "text",
    options: [],
    category: "custom",
    maxLength: null,
    ...overrides,
  };
}

const formQuestions: FormQuestion[] = [
  question({ key: "first_name", label: "First Name", required: true, category: "standard" }),
  question({ key: "resume", label: "Resume", kind: "file", required: true, category: "resume" }),
  question({ key: "cover_letter", label: "Cover Letter", kind: "file", category: "cover_letter" }),
  question({ key: "question_1", label: "Why Acme?", kind: "textarea", required: true }),
  question({
    key: "question_2",
    label: "Are you legally authorized to work in the United States?",
    kind: "select",
    required: true,
    category: "authorization",
    options: [
      { label: "Yes", value: "Yes" },
      { label: "No", value: "No" },
    ],
  }),
  question({
    key: "demographic_question_1",
    label: "Gender",
    kind: "select",
    category: "eeo",
    options: [
      { label: "Male", value: "1" },
      { label: "Decline To Self Identify", value: "4" },
    ],
  }),
];

interface FakeSteps extends TailorSteps {
  calls: { tailor: number; judge: number; coverLetter: number; answers: number };
  feedback: { tailor: string[][]; coverLetter: string[][]; answers: string[][] };
}

function fakeSteps(script: {
  tailor?: (TailoredResume | Error)[];
  coverLetter?: CoverLetter | Error;
  answers?: DraftedAnswers | Error;
  judge?: (lines: readonly { path: string }[]) => JudgedLine[];
}): FakeSteps {
  const resumes = script.tailor ?? [goodResume];
  const steps: FakeSteps = {
    calls: { tailor: 0, judge: 0, coverLetter: 0, answers: 0 },
    feedback: { tailor: [], coverLetter: [], answers: [] },
    tailor: (input) => {
      steps.calls.tailor += 1;
      steps.feedback.tailor.push([...input.feedback]);
      const next = resumes[Math.min(steps.calls.tailor - 1, resumes.length - 1)];
      if (next === undefined || next instanceof Error)
        return Promise.reject(next ?? new Error("x"));
      return Promise.resolve(step(next));
    },
    judge: (input) => {
      steps.calls.judge += 1;
      const verdicts =
        script.judge?.(input.lines) ??
        input.lines.map((l) => ({
          document: l.path.startsWith("cover_letter:")
            ? ("cover_letter" as const)
            : l.path.startsWith("answers:")
              ? ("answers" as const)
              : ("resume" as const),
          path: l.path.replace(/^[a-z_]+:/, ""),
          verdict: "supported" as const,
          reason: "ok",
        }));
      return Promise.resolve(step(verdicts, 0.05));
    },
    coverLetter: (input) => {
      steps.calls.coverLetter += 1;
      steps.feedback.coverLetter.push([...input.feedback]);
      const out = script.coverLetter ?? goodLetter;
      return out instanceof Error ? Promise.reject(out) : Promise.resolve(step(out));
    },
    answers: (input) => {
      steps.calls.answers += 1;
      steps.feedback.answers.push([...input.feedback]);
      const out = script.answers ?? {
        question_1: { text: "Because of the ledger work.", sourceIds: ["acme-ledger-rewrite"] },
      };
      return out instanceof Error ? Promise.reject(out) : Promise.resolve(step(out));
    },
  };
  return steps;
}

async function seeded(
  options: { status?: "tailoring" | "scored"; feedback?: string | null; job?: Job } = {},
): Promise<Store> {
  const store = createMemoryStore();
  const job = options.job ?? makeJob();
  await store.jobs.create(job);
  await savePosting(store, job);
  await store.applications.create({
    jobId: job.id,
    status: options.status ?? "tailoring",
    history: [],
    filterReasons: [],
    fit: {
      score: 88,
      summary: "Good",
      strengths: [],
      gaps: [],
      dealBreakers: [],
      model: "fake",
      scoredAt: NOW.toISOString(),
    },
    revisions: 0,
    approvedRevision: null,
    feedback: options.feedback ?? null,
    openQuestionIds: [],
    lease: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  });
  return store;
}

function deps(
  store: Store,
  steps: TailorSteps,
  overrides: Partial<TailorStageDeps> = {},
): TailorStageDeps & { log: ReturnType<typeof recordingLogger> } {
  const log = recordingLogger();
  return {
    store,
    profile,
    preferences: makePreferences(),
    bank,
    fetchQuestions: () =>
      Promise.resolve({ source: "api", questions: formQuestions, raw: { questions: [] } }),
    steps,
    render: {
      resume: () => Promise.resolve({ pdf: new Uint8Array([1, 2, 3]), pages: 1 }),
      coverLetter: () => Promise.resolve({ pdf: new Uint8Array([4, 5]), pages: 1 }),
    },
    now: () => NOW,
    budget: { limitUsd: 5, plannedUsd: 1 },
    ...overrides,
    log,
  };
}

describe("runTailor", () => {
  it("tailors, checks, renders, writes the revision and moves to ready_for_review", async () => {
    const store = await seeded();
    const steps = fakeSteps({});
    const d = deps(store, steps);
    const result = await runTailor(JOB_ID, d);
    expect(result).toMatchObject({
      outcome: "ready_for_review",
      rev: 1,
      fidelity: { passed: true, attempt: 1, issueCount: 0 },
      openQuestions: 0,
      llmAnswers: 1,
      autoApproved: false,
      autoApprovalReasons: ["mode_review_all"],
    });
    expect(steps.calls).toEqual({ tailor: 1, judge: 1, coverLetter: 1, answers: 1 });

    const app = await store.applications.get(JOB_ID);
    expect(app).toMatchObject({ status: "ready_for_review", revisions: 1, feedback: null });

    const revision = await store.revisions.get(JOB_ID, 1);
    expect(revision).not.toBeNull();
    expect(revision).toMatchObject({
      source: "pipeline",
      resume: goodResume,
      coverLetter: goodLetter,
      resumePages: 1,
      fidelity: { passed: true, attempt: 1 },
    });
    expect(Object.keys(revision?.steps ?? {})).toEqual([
      "tailor-resume",
      "cover-letter",
      "answer-questions",
      "verify-fidelity",
    ]);
    expect(revision?.usage.costUsd).toBeCloseTo(0.35);
    const byKey = Object.fromEntries((revision?.answers ?? []).map((a) => [a.key, a]));
    expect(byKey.first_name).toMatchObject({ value: "Alex", source: "profile" });
    expect(byKey.resume).toMatchObject({ value: "resume", source: "document" });
    expect(byKey.cover_letter).toMatchObject({ value: "cover_letter", source: "document" });
    expect(byKey.question_1).toMatchObject({
      value: "Because of the ledger work.",
      source: "llm",
      sourceIds: ["acme-ledger-rewrite"],
    });
    expect(byKey.question_2).toMatchObject({
      value: "Yes",
      source: "bank",
      ref: "work-authorization",
    });
    expect(byKey.demographic_question_1).toMatchObject({ value: "4", source: "eeo" });

    // Files, questions and spend.
    const files = revision?.files;
    expect(await store.objects.getBytes(files?.resumePdf ?? "")).toEqual(new Uint8Array([1, 2, 3]));
    expect((await store.objects.get(files?.coverLetterTxt ?? ""))?.body).toContain("ledger work");
    expect((await store.objects.get(files?.fidelityJson ?? ""))?.body).toContain('"passed":true');
    expect((await store.objects.get(questionsKey(makeJob())))?.body).toBe('{"questions":[]}');
    expect((await store.formQuestions.get(JOB_ID))?.questions).toHaveLength(6);
    expect((await store.counters.llmSpend("2026-12-15")).costUsd).toBeCloseTo(0.35);
    expect(d.log.lines.some((l) => l.message === "ready for review")).toBe(true);
  });

  it("regenerates only the failing document with the violations as feedback", async () => {
    const store = await seeded({ feedback: "Mention Go more." });
    const steps = fakeSteps({ tailor: [inflatedResume, goodResume] });
    const result = await runTailor(JOB_ID, deps(store, steps));
    expect(result).toMatchObject({
      outcome: "ready_for_review",
      fidelity: { passed: true, attempt: 2 },
    });
    expect(steps.calls).toEqual({ tailor: 2, judge: 1, coverLetter: 1, answers: 1 });
    expect(steps.feedback.tailor[0]).toEqual(["Mention Go more."]);
    expect(steps.feedback.tailor[1]?.[0]).toBe("Mention Go more.");
    expect(steps.feedback.tailor[1]?.[1]).toMatch(/number_not_in_source|50/);
    const revision = await store.revisions.get(JOB_ID, 1);
    expect(Object.keys(revision?.steps ?? {})).toContain("tailor-resume#2");
    expect(revision?.feedback).toBe("Mention Go more.");
    expect((await store.applications.get(JOB_ID))?.feedback).toBeNull();
  });

  it("trims a role's extra bullets instead of spending a regeneration on them", async () => {
    const store = await seeded();
    const [acme, ...rest] = goodResume.experience;
    if (acme === undefined) throw new Error("fixture");
    const extra = acme.bullets[1];
    if (extra === undefined) throw new Error("fixture");
    const overfull: TailoredResume = {
      ...goodResume,
      experience: [{ ...acme, bullets: [...acme.bullets, extra, extra, extra, extra] }, ...rest],
    };
    const steps = fakeSteps({ tailor: [overfull] });
    const result = await runTailor(JOB_ID, deps(store, steps));
    expect(result).toMatchObject({
      outcome: "ready_for_review",
      fidelity: { passed: true, attempt: 1 },
    });
    expect(steps.calls.tailor).toBe(1);
  });

  it("goes to needs_attention with the revision kept when fidelity still fails", async () => {
    const store = await seeded();
    const steps = fakeSteps({
      judge: (lines) =>
        lines.map((l) => ({
          document: "resume",
          path: l.path.replace(/^resume:/, ""),
          verdict: l.path === "resume:summary" ? "exaggerated" : "supported",
          reason: "inflated",
        })),
    });
    const result = await runTailor(JOB_ID, deps(store, steps));
    expect(result).toMatchObject({
      outcome: "needs_attention",
      reason: FIDELITY_FAILED_REASON,
      rev: 1,
    });
    expect(steps.calls).toEqual({ tailor: 2, judge: 2, coverLetter: 1, answers: 1 });
    const app = await store.applications.get(JOB_ID);
    expect(app?.status).toBe("needs_attention");
    expect(app?.history.at(-1)?.reason).toBe(FIDELITY_FAILED_REASON);
    const revision = await store.revisions.get(JOB_ID, 1);
    expect(revision?.fidelity).toMatchObject({ passed: false, attempt: 2, exaggerated: 1 });
  });

  it("creates an open question for a required question with no safe source and never asks the LLM", async () => {
    const store = await seeded();
    const steps = fakeSteps({});
    const attestation = question({
      key: "question_9",
      label: "I certify that the information provided is accurate",
      kind: "checkbox",
      required: true,
      category: "attestation",
    });
    const result = await runTailor(
      JOB_ID,
      deps(store, steps, {
        fetchQuestions: () =>
          Promise.resolve({ source: "api", questions: [...formQuestions, attestation], raw: {} }),
      }),
    );
    expect(result).toMatchObject({ outcome: "ready_for_review", openQuestions: 1 });
    const app = await store.applications.get(JOB_ID);
    expect(app?.openQuestionIds).toHaveLength(1);
    const open = await store.openQuestions.listByStatus("open");
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      label: attestation.label,
      jobIds: [JOB_ID],
      category: "attestation",
    });
    const revision = await store.revisions.get(JOB_ID, 1);
    const answer = revision?.answers.find((a) => a.key === "question_9");
    expect(answer).toMatchObject({ value: null, source: "open", ref: open[0]?.id });
  });

  it("hides a project marked inDocuments: false from the resume and letter steps, not from answers", async () => {
    const [first] = profile.projects;
    if (first === undefined) throw new Error("the example profile has a project");
    const hidden = { ...profile, projects: [{ ...first, inDocuments: false }] };
    const store = await seeded();
    const steps = fakeSteps({});
    const base = fakeSteps({});
    const seen = { tailor: -1, coverLetter: -1, answers: -1 };
    steps.tailor = (input) => {
      seen.tailor = input.profile.projects.length;
      return base.tailor(input);
    };
    steps.coverLetter = (input) => {
      seen.coverLetter = input.profile.projects.length;
      return base.coverLetter(input);
    };
    steps.answers = (input) => {
      seen.answers = input.profile.projects.length;
      return base.answers(input);
    };
    await runTailor(JOB_ID, { ...deps(store, steps), profile: hidden });
    expect(seen).toEqual({ tailor: 0, coverLetter: 0, answers: 1 });
  });

  it("fails a resume or letter that cites a project marked inDocuments: false", () => {
    const [first] = profile.projects;
    if (first === undefined) throw new Error("the example profile has a project");
    const hidden = documentProfile({ ...profile, projects: [{ ...first, inDocuments: false }] });
    const resume: TailoredResume = {
      ...goodResume,
      projects: [
        {
          projectId: first.id,
          bullets: [{ text: "Built it.", sourceIds: [first.bullets[0]?.id ?? ""] }],
        },
      ],
    };
    expect(checkResume(resume, hidden).map((i) => i.check)).toContain("unknown_project");
    const letter = { paragraphs: [{ text: "I built it.", sourceIds: [first.id] }] };
    const issues = checkCoverLetter(letter, hidden, { postingText: "" });
    expect(issues.map((i) => i.check)).toContain("unknown_source");
  });

  it("hands a required question the model left empty to you as an open question", async () => {
    const store = await seeded();
    const steps = fakeSteps({ answers: {} });
    const result = await runTailor(JOB_ID, deps(store, steps));
    expect(result).toMatchObject({ outcome: "ready_for_review", openQuestions: 1 });
    const open = await store.openQuestions.listByStatus("open");
    expect(open).toEqual([expect.objectContaining({ label: "Why Acme?", jobIds: [JOB_ID] })]);
    const revision = await store.revisions.get(JOB_ID, 1);
    const answer = revision?.answers.find((a) => a.key === "question_1");
    expect(answer).toMatchObject({ value: null, source: "open", ref: open[0]?.id });
  });

  it("regenerates an answer that talks about the profile instead of in your voice", async () => {
    const store = await seeded();
    let call = 0;
    const steps = fakeSteps({});
    steps.answers = (input) => {
      call += 1;
      steps.calls.answers += 1;
      steps.feedback.answers.push([...input.feedback]);
      const text =
        call === 1
          ? "My profile doesn't include this, so I'll fill it in before submitting."
          : "Because of the ledger work.";
      return Promise.resolve(step({ question_1: { text, sourceIds: ["acme-ledger-rewrite"] } }));
    };
    const result = await runTailor(JOB_ID, deps(store, steps));
    expect(result).toMatchObject({ outcome: "ready_for_review" });
    expect(steps.calls.answers).toBe(2);
    expect(steps.feedback.answers[1]?.join(" ")).toContain(
      '"My profile" reads as written about the candidate',
    );
  });

  it("skips the cover letter when neither the form nor the posting asks for one", async () => {
    const store = await seeded();
    const steps = fakeSteps({});
    const result = await runTailor(
      JOB_ID,
      deps(store, steps, {
        fetchQuestions: () =>
          Promise.resolve({
            source: "api",
            questions: formQuestions.filter((q) => q.category !== "cover_letter"),
            raw: {},
          }),
      }),
    );
    expect(result.outcome).toBe("ready_for_review");
    expect(steps.calls.coverLetter).toBe(0);
    const revision = await store.revisions.get(JOB_ID, 1);
    expect(revision?.coverLetter).toBeNull();
    expect(revision?.files.coverLetterPdf).toBeNull();
  });

  it("works without any form questions (unsupported ATS): resume only, letter when the posting asks", async () => {
    const job = makeJob({ descriptionText: "Please include a cover letter." });
    const store = await seeded({ job });
    const steps = fakeSteps({});
    const result = await runTailor(
      JOB_ID,
      deps(store, steps, { fetchQuestions: () => Promise.resolve(null) }),
    );
    expect(result).toMatchObject({ outcome: "ready_for_review", llmAnswers: 0 });
    expect(steps.calls).toMatchObject({ coverLetter: 1, answers: 0 });
    expect(await store.formQuestions.get(JOB_ID)).toBeNull();
    const revision = await store.revisions.get(JOB_ID, 1);
    expect(revision?.answers).toEqual([]);
    expect(revision?.questionsHash).toBeNull();
  });

  it("marks a refusal or persistent invalid output as needs_attention without a revision", async () => {
    for (const error of [
      new LlmRefusalError("cyber", null),
      new LlmOutputError("invalid_output", []),
    ]) {
      const store = await seeded();
      const result = await runTailor(JOB_ID, deps(store, fakeSteps({ tailor: [error] })));
      expect(result).toMatchObject({ outcome: "needs_attention", reason: error.name, rev: null });
      expect((await store.applications.get(JOB_ID))?.status).toBe("needs_attention");
      expect(await store.revisions.latest(JOB_ID)).toBeNull();
    }
  });

  it("throws for transient failures so the message is retried", async () => {
    const store = await seeded();
    await expect(
      runTailor(JOB_ID, deps(store, fakeSteps({ tailor: [new Error("socket hang up")] }))),
    ).rejects.toBeInstanceOf(TailorFailedError);
    expect((await store.applications.get(JOB_ID))?.status).toBe("tailoring");

    const store2 = await seeded();
    await expect(
      runTailor(
        JOB_ID,
        deps(store2, fakeSteps({}), { fetchQuestions: () => Promise.reject(new Error("503")) }),
      ),
    ).rejects.toBeInstanceOf(TailorFailedError);
  });

  it("leaves the application alone when the budget is exhausted, paused, missing or stale", async () => {
    const store = await seeded();
    await store.counters.addLlmSpend("2026-12-15", 4.5, 1);
    expect((await runTailor(JOB_ID, deps(store, fakeSteps({})))).outcome).toBe("budget_exhausted");
    expect((await store.applications.get(JOB_ID))?.status).toBe("tailoring");

    await store.flags.set({ pipelineEnabled: false }, NOW);
    expect((await runTailor(JOB_ID, deps(store, fakeSteps({})))).outcome).toBe("paused");

    expect(
      (await runTailor("greenhouse:acme:404", deps(createMemoryStore(), fakeSteps({})))).outcome,
    ).toBe("missing");
    const scored = await seeded({ status: "scored" });
    expect(await runTailor(JOB_ID, deps(scored, fakeSteps({})))).toEqual({
      outcome: "stale",
      jobId: JOB_ID,
      status: "scored",
    });
  });

  it("applies the auto-approval policy, which declines without adapter history", async () => {
    const store = await seeded();
    await store.flags.set({ submissionsEnabled: true }, NOW);
    const result = await runTailor(
      JOB_ID,
      deps(store, fakeSteps({}), {
        preferences: makePreferences({
          autonomy: { mode: "auto_submit", autoSubmitMinScore: 80, perCompanyCapPer30Days: 2 },
        }),
      }),
    );
    expect(result).toMatchObject({
      outcome: "ready_for_review",
      autoApproved: false,
      autoApprovalReasons: ["llm_answers", "adapter_history_missing"],
    });
    expect((await store.applications.get(JOB_ID))?.status).toBe("ready_for_review");
  });
});

describe("capBulletsPerRole", () => {
  it("keeps the first five bullets of a longer role, in order, and leaves the rest alone", () => {
    const line = (n: number) => ({ text: `Bullet ${String(n)}.`, sourceIds: [`b${String(n)}`] });
    const resume: TailoredResume = {
      ...goodResume,
      experience: [
        { experienceId: "long", bullets: [1, 2, 3, 4, 5, 6, 7].map(line) },
        { experienceId: "short", bullets: [line(8)] },
      ],
    };
    const capped = capBulletsPerRole(resume);
    expect(capped.experience[0]?.bullets.map((b) => b.text)).toEqual(
      [1, 2, 3, 4, 5].map((n) => `Bullet ${String(n)}.`),
    );
    expect(capped.experience[1]).toEqual(resume.experience[1]);
    expect(capBulletsPerRole(goodResume)).toBe(goodResume);
  });
});

describe("renderToFit", () => {
  const line = (n: number) => ({ text: `Bullet ${String(n)}.`, sourceIds: [`b${String(n)}`] });
  const long: TailoredResume = {
    ...goodResume,
    experience: [
      { experienceId: "recent", bullets: [1, 2, 3].map(line) },
      { experienceId: "older", bullets: [4, 5, 6].map(line) },
      { experienceId: "oldest", bullets: [7, 8].map(line) },
    ],
    projects: [
      { projectId: "p1", bullets: [line(9)] },
      { projectId: "p2", bullets: [line(10), line(11)] },
    ],
  };
  const count = (r: TailoredResume) =>
    [...r.experience, ...r.projects].reduce((n, e) => n + e.bullets.length, 0);
  const renderer = (max: number) => (r: TailoredResume) =>
    Promise.resolve({ pdf: new Uint8Array(), pages: count(r) > max ? 2 : 1 });

  it("leaves a resume that fits alone", async () => {
    const result = await renderToFit(renderer(11), long, 1);
    expect(result).toMatchObject({ dropped: 0, rendered: { pages: 1 } });
    expect(result.resume).toBe(long);
  });

  it("drops project bullets first, then bullets of the oldest role above the minimum", async () => {
    const one = await renderToFit(renderer(10), long, 1);
    expect(one.resume.projects.map((p) => p.bullets.length)).toEqual([1, 1]);
    const four = await renderToFit(renderer(7), long, 1);
    expect(four).toMatchObject({ dropped: 4, rendered: { pages: 1 } });
    expect(four.resume.projects).toEqual([]);
    expect(four.resume.experience.map((e) => e.bullets.length)).toEqual([3, 2, 2]);
  });

  it("stops at the minimum and reports the resume as still too long", async () => {
    const result = await renderToFit(renderer(0), long, 1);
    expect(result.resume.experience.map((e) => e.bullets.length)).toEqual([2, 2, 2]);
    expect(result.rendered.pages).toBe(2);
    expect(dropLeastImportantBullet(result.resume)).toBeNull();
  });
});

describe("wantsCoverLetter", () => {
  it("is true for a cover letter field or a posting that asks for one", () => {
    expect(wantsCoverLetter([], makeJob())).toBe(false);
    expect(wantsCoverLetter([], makeJob({ descriptionText: "Send a cover letter." }))).toBe(true);
    expect(wantsCoverLetter([question({ category: "cover_letter" })], makeJob())).toBe(true);
  });
});
