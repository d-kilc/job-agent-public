import {
  parseConfigFile,
  type Application,
  type DocumentRevision,
  type FormQuestion,
  type Job,
  type JobId,
  type SubmissionAttempt,
} from "@job-agent/core";
import { configKey, createMemoryStore, revisionFileKeys, type Store } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { NOW, makeJob } from "./__fixtures__/job.ts";
import { exampleProfile } from "./__fixtures__/profile.ts";
import { readFileSync } from "node:fs";
import {
  answerOpenQuestion,
  approveApplication,
  editAnswers,
  editCoverLetter,
  regenerateApplication,
  type ReviewDeps,
} from "./review.ts";
import { savePosting } from "./stages/posting.ts";

const profile = exampleProfile();
const JOB_ID: JobId = "greenhouse:acme:1001";
const OPEN_ID = "q-hash-1";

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

const questions: FormQuestion[] = [
  question({
    key: "cover_letter_text",
    label: "Cover Letter",
    kind: "textarea",
    category: "cover_letter",
  }),
  question({
    key: "question_1",
    label: "Are you willing to relocate?",
    kind: "select",
    required: true,
    options: [
      { label: "Yes", value: "yes" },
      { label: "No", value: "no" },
    ],
  }),
  question({ key: "question_2", label: "Why Acme?", kind: "textarea", maxLength: 20 }),
];

function revision(
  jobId: JobId,
  rev: number,
  overrides: Partial<DocumentRevision> = {},
): DocumentRevision {
  const keys = revisionFileKeys(makeJob(), rev);
  return {
    jobId,
    rev,
    source: "pipeline",
    basedOn: null,
    edited: [],
    createdAt: NOW.toISOString(),
    resume: {
      summary: null,
      experience: [
        {
          experienceId: "acme-payments",
          bullets: [{ text: "x", sourceIds: ["acme-idempotency"] }],
        },
      ],
      projects: [],
      skills: [],
      educationIds: [],
      requirementsAddressed: [],
    },
    coverLetter: { paragraphs: [{ text: "Original letter.", sourceIds: [] }] },
    answers: [
      {
        key: "cover_letter_text",
        value: "Original letter.",
        source: "document",
        sourceIds: [],
        ref: null,
      },
      { key: "question_1", value: null, source: "open", sourceIds: [], ref: OPEN_ID },
      {
        key: "question_2",
        value: "Ledger work.",
        source: "llm",
        sourceIds: ["acme-ledger-rewrite"],
        ref: null,
      },
    ],
    questionsHash: "h",
    fidelity: { passed: true, attempt: 1, issueCount: 0, exaggerated: 0, unsupported: 0 },
    resumePages: 1,
    files: { ...keys, coverLetterTxt: keys.coverLetterTxt, coverLetterPdf: keys.coverLetterPdf },
    steps: {},
    usage: {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      costUsd: 0.2,
    },
    feedback: null,
    ...overrides,
  };
}

async function seeded(options: { status?: Application["status"]; open?: boolean; job?: Job } = {}) {
  const store = createMemoryStore();
  const job = options.job ?? makeJob();
  await store.jobs.create(job);
  await savePosting(store, job);
  const open = options.open ?? true;
  const rev = revision(
    job.id,
    1,
    open ? {} : { answers: revision(job.id, 1).answers.filter((a) => a.source !== "open") },
  );
  await store.revisions.put(rev);
  await store.formQuestions.put({
    jobId: job.id,
    source: "api",
    fetchedAt: NOW.toISOString(),
    hash: "h",
    questions,
  });
  await store.applications.create({
    jobId: job.id,
    status: options.status ?? "ready_for_review",
    history: [],
    filterReasons: [],
    fit: null,
    revisions: 1,
    approvedRevision: null,
    feedback: null,
    openQuestionIds: open ? [OPEN_ID] : [],
    lease: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  });
  if (open) {
    await store.openQuestions.ask({
      id: OPEN_ID,
      label: "Are you willing to relocate?",
      description: null,
      kind: "select",
      options: questions[1]?.options ?? [],
      category: "custom",
      required: true,
      status: "open",
      jobIds: [job.id],
      firstJobId: job.id,
      createdAt: NOW.toISOString(),
      answeredAt: null,
      answerId: null,
    });
  }
  await store.objects.put(
    configKey("answers"),
    readFileSync(new URL("../../../profile/answers.example.yaml", import.meta.url), "utf8"),
  );
  return store;
}

function deps(
  store: Store,
  overrides: Partial<ReviewDeps> = {},
): ReviewDeps & { enqueued: JobId[] } {
  const enqueued: JobId[] = [];
  return {
    store,
    now: () => NOW,
    enqueueTailor: (jobId) => {
      enqueued.push(jobId);
      return Promise.resolve();
    },
    renderCoverLetter: () => Promise.resolve({ pdf: new Uint8Array([9]) }),
    loadProfile: () => Promise.resolve(profile),
    enqueued,
    ...overrides,
  };
}

describe("approveApplication", () => {
  it("pins the latest revision once no question is open", async () => {
    const store = await seeded({ open: false });
    const result = await approveApplication(deps(store), JOB_ID, 1);
    expect(result).toMatchObject({
      outcome: "ok",
      application: { status: "approved", approvedRevision: 1 },
    });
    expect((await store.applications.get(JOB_ID))?.history.at(-1)).toMatchObject({
      to: "approved",
      actor: "user",
    });
  });

  it("is blocked by open questions, a stale revision, or no revision; invalid from other statuses", async () => {
    const store = await seeded();
    expect(await approveApplication(deps(store), JOB_ID, 1)).toEqual({
      outcome: "blocked",
      reason: "open_questions",
    });
    const closed = await seeded({ open: false });
    expect(await approveApplication(deps(closed), JOB_ID, 2)).toEqual({
      outcome: "blocked",
      reason: "not_latest_revision",
    });
    const scored = await seeded({ status: "scored", open: false });
    expect(await approveApplication(deps(scored), JOB_ID, 1)).toMatchObject({
      outcome: "invalid",
      from: "scored",
    });
    expect(await approveApplication(deps(createMemoryStore()), JOB_ID, 1)).toEqual({
      outcome: "not_found",
    });
  });
});

describe("approveApplication after a runner attempt (invariant 2: once per job)", () => {
  const attempt = (
    reason: SubmissionAttempt["reason"],
    evidence: string | null = null,
  ): SubmissionAttempt => ({
    jobId: JOB_ID,
    startedAt: "2026-12-15T11:00:00.000Z",
    owner: "runner-1",
    revision: 1,
    finishedAt: "2026-12-15T11:05:00.000Z",
    outcome: "needs_attention",
    reason,
    fieldKeys: [],
    evidence,
    artifacts: { beforeSubmit: null, afterSubmit: null, trace: null },
  });

  it("refuses to re-approve after an attempt that may have sent the form, unless you confirm it did not", async () => {
    for (const unclear of [
      attempt("lease_expired"),
      attempt("unknown_outcome"),
      attempt("challenge_timeout"),
      attempt("error", "after clicking submit: Error: crash"),
    ]) {
      const store = await seeded({ status: "needs_attention", open: false });
      await store.attempts.put(unclear);
      expect(await approveApplication(deps(store), JOB_ID, 1)).toEqual({
        outcome: "blocked",
        reason: "attempt_may_have_submitted",
      });
      expect(await approveApplication(deps(store), JOB_ID, 1, true)).toMatchObject({
        outcome: "ok",
        application: { status: "approved" },
      });
      expect((await store.applications.get(JOB_ID))?.history.at(-1)?.reason).toBe(
        "you confirmed the earlier attempt did not submit",
      );
    }
  });

  it("re-approves without confirmation when the attempt never reached submit", async () => {
    for (const safe of [
      attempt("form_changed"),
      attempt("fill_failed"),
      attempt("validation_errors"),
      attempt("error", "before clicking submit: Error: no network"),
    ]) {
      const store = await seeded({ status: "needs_attention", open: false });
      await store.attempts.put(safe);
      expect((await approveApplication(deps(store), JOB_ID, 1)).outcome).toBe("ok");
    }
  });
});

describe("regenerateApplication", () => {
  it("stores the feedback, moves to tailoring and enqueues", async () => {
    const store = await seeded();
    const d = deps(store);
    const result = await regenerateApplication(d, JOB_ID, "More Go, less Python.");
    expect(result).toMatchObject({
      outcome: "ok",
      application: { status: "tailoring", feedback: "More Go, less Python." },
    });
    expect(d.enqueued).toEqual([JOB_ID]);
  });
});

describe("editCoverLetter", () => {
  it("appends a user revision with the text, a new PDF and the letter answers updated", async () => {
    const store = await seeded();
    const result = await editCoverLetter(deps(store), JOB_ID, "My own words.\n\nSecond paragraph.");
    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") return;
    expect(result.revision).toMatchObject({
      rev: 2,
      source: "user",
      basedOn: 1,
      edited: ["cover_letter", "answers"],
      coverLetter: {
        paragraphs: [
          { text: "My own words.", sourceIds: [] },
          { text: "Second paragraph.", sourceIds: [] },
        ],
      },
    });
    expect(result.revision.answers[0]).toMatchObject({
      key: "cover_letter_text",
      value: "My own words.\n\nSecond paragraph.",
      source: "user",
    });
    expect(result.revision.files.coverLetterTxt).toBe(
      revisionFileKeys(makeJob(), 2).coverLetterTxt,
    );
    expect((await store.objects.get(result.revision.files.coverLetterTxt ?? ""))?.body).toBe(
      "My own words.\n\nSecond paragraph.",
    );
    expect(await store.objects.getBytes(result.revision.files.coverLetterPdf ?? "")).toEqual(
      new Uint8Array([9]),
    );
    expect(result.revision.files.resumePdf).toBe(revisionFileKeys(makeJob(), 1).resumePdf);
    expect((await store.applications.get(JOB_ID))?.revisions).toBe(2);
    expect(await store.revisions.list(JOB_ID)).toHaveLength(2);
  });

  it("leaves the PDF out without a renderer and refuses outside review", async () => {
    const store = await seeded();
    const result = await editCoverLetter(deps(store, { renderCoverLetter: null }), JOB_ID, "Text.");
    expect(result.outcome).toBe("ok");
    if (result.outcome === "ok") expect(result.revision.files.coverLetterPdf).toBeNull();
    const scored = await seeded({ status: "scored" });
    expect(await editCoverLetter(deps(scored), JOB_ID, "Text.")).toEqual({
      outcome: "blocked",
      reason: "status_scored",
    });
  });
});

describe("editAnswers", () => {
  it("validates against the form and unblocks approval when the open answer is filled in", async () => {
    const store = await seeded();
    const bad = await editAnswers(deps(store), JOB_ID, [
      { key: "question_1", value: "maybe" },
      { key: "question_2", value: "x".repeat(21) },
      { key: "nope", value: "x" },
    ]);
    expect(bad).toEqual({
      outcome: "invalid_answers",
      problems: [
        { key: "question_1", problem: "must be one of the question's options" },
        { key: "question_2", problem: "must be at most 20 characters" },
        { key: "nope", problem: "not a question on this form" },
      ],
    });
    const result = await editAnswers(deps(store), JOB_ID, [{ key: "question_1", value: "yes" }]);
    expect(result).toMatchObject({
      outcome: "ok",
      application: { revisions: 2, openQuestionIds: [] },
    });
    if (result.outcome !== "ok") return;
    expect(result.revision.answers[1]).toEqual({
      key: "question_1",
      value: "yes",
      source: "user",
      sourceIds: [],
      ref: null,
    });
    expect(result.revision.edited).toEqual(["answers"]);
    expect(await approveApplication(deps(store), JOB_ID, 2)).toMatchObject({ outcome: "ok" });
  });
});

describe("answerOpenQuestion", () => {
  it("appends to the bank, marks the question answered and re-answers the waiting application", async () => {
    const store = await seeded();
    const result = await answerOpenQuestion(deps(store), OPEN_ID, "Yes");
    expect(result).toMatchObject({
      outcome: "ok",
      question: { status: "answered", answerId: `q-${OPEN_ID}` },
      answer: {
        id: `q-${OPEN_ID}`,
        match: ["Are you willing to relocate?"],
        answer: "Yes",
        kind: "choice",
      },
      reansweredJobIds: [JOB_ID],
    });
    const bank = parseConfigFile(
      "answers",
      (await store.objects.get(configKey("answers")))?.body ?? "",
    );
    expect(bank.ok && bank.value.answers.some((a) => a.id === `q-${OPEN_ID}`)).toBe(true);
    const latest = await store.revisions.latest(JOB_ID);
    expect(latest).toMatchObject({ rev: 2, source: "user", edited: ["answers"] });
    expect(latest?.answers[1]).toMatchObject({
      key: "question_1",
      value: "yes",
      source: "bank",
      ref: `q-${OPEN_ID}`,
    });
    expect((await store.applications.get(JOB_ID))?.openQuestionIds).toEqual([]);
    expect(await answerOpenQuestion(deps(store), OPEN_ID, "Yes")).toMatchObject({
      outcome: "already_answered",
    });
    expect(await answerOpenQuestion(deps(store), "missing", "Yes")).toEqual({
      outcome: "not_found",
    });
  });
});
