import {
  toJobRecord,
  type ApplicationDetail,
  type AttemptFailureReason,
  type FidelityReport,
  type SubmissionAttempt,
} from "@job-agent/core";
import { describe, expect, it } from "vitest";
import {
  makeApplication,
  makeFormQuestions,
  makeJob,
  makeQuestion,
  makeRevision,
} from "../test/fake-api.tsx";
import { attentionFeedback, attentionFor, attentionTitle } from "./attention.ts";

const job = makeJob();
const FIT = {
  score: 80,
  summary: "Good.",
  strengths: [],
  gaps: [],
  dealBreakers: [],
  model: "test",
  scoredAt: "2026-12-10T02:00:00Z",
};

function held(reason: string, overrides: Partial<ApplicationDetail> = {}): ApplicationDetail {
  return {
    job: toJobRecord(job),
    posting: job,
    application: makeApplication(job.id, "needs_attention", {
      fit: FIT,
      revisions: 1,
      history: [
        {
          from: "tailoring",
          to: "needs_attention",
          at: "2026-12-15T11:00:00Z",
          actor: "system",
          reason,
        },
      ],
    }),
    evaluation: null,
    revisions: [makeRevision(job.id, 1)],
    fidelityReport: null,
    questions: makeFormQuestions(job.id, [makeQuestion()]),
    openQuestions: [],
    attempts: [],
    emails: [],
    ...overrides,
  };
}

const report: FidelityReport = {
  attempt: 2,
  passed: false,
  issues: [
    {
      check: "source_outside_section",
      document: "resume",
      path: "summary",
      message: 'source "x" is a experience entry and can\'t support this line',
    },
    {
      check: "number_not_in_source",
      document: "resume",
      path: "summary",
      message: "2 is not in the cited sources",
    },
  ],
  judge: {
    model: "test",
    lines: [
      { document: "resume", path: "experience[0].bullets[0]", verdict: "supported", reason: "ok" },
      {
        document: "cover_letter",
        path: "paragraphs[1]",
        verdict: "unsupported",
        reason: "No source.",
      },
      { document: "answers", path: "question_1", verdict: "exaggerated", reason: "Overstates it." },
    ],
  },
};

function attempt(reason: AttemptFailureReason, fieldKeys: string[] = []): SubmissionAttempt {
  return {
    jobId: job.id,
    startedAt: "2026-12-15T10:00:00Z",
    owner: "runner-abc",
    revision: 1,
    finishedAt: "2026-12-15T10:02:00Z",
    outcome: "needs_attention",
    reason,
    fieldKeys,
    evidence: "what happened",
    artifacts: { beforeSubmit: null, afterSubmit: null, trace: null },
  };
}

describe("attentionFor", () => {
  it("names each flagged line once, with its text, reasons and where to fix it", () => {
    const attention = attentionFor(held("fidelity_failed", { fidelityReport: report }));
    expect(attention?.title).toBe("Some wording needs your check");
    expect(attention?.items).toMatchObject([
      {
        where: "Resume summary",
        quote: "Backend engineer who ships payment systems.",
        reasons: [
          "It's based on a profile entry that belongs to a different role or section.",
          "The profile entries behind this line don't mention 2.",
        ],
        target: { kind: "regenerate" },
        handled: false,
      },
      {
        problem: "Not backed by your profile",
        where: "Cover letter",
        quote: "At Acme Payments I led the ledger rewrite.",
        target: { kind: "cover_letter" },
      },
      {
        problem: "May be overstated",
        where: "Why Acme?",
        quote: "Because of the payments work.",
        target: { kind: "answer", key: "question_1" },
      },
    ]);
  });

  it("marks what you already changed, against the revision the report describes", () => {
    const first = makeRevision(job.id, 1);
    const edited = makeRevision(job.id, 2, {
      source: "user",
      coverLetter: { paragraphs: [{ text: "Rewritten.", sourceIds: [] }] },
      answers: first.answers.map((a) =>
        a.key === "question_1" ? { ...a, value: "My own words.", source: "user" as const } : a,
      ),
    });
    const items =
      attentionFor(held("fidelity_failed", { fidelityReport: report, revisions: [first, edited] }))
        ?.items ?? [];
    expect(items.map((i) => i.handled)).toEqual([false, true, true]);
    expect(items[2]?.quote).toBe("Because of the payments work.");
    const feedback = attentionFeedback(items);
    expect(feedback).toContain("Resume summary:");
    expect(feedback).not.toContain("Cover letter");
  });

  it("explains a runner stop, points at the fields and keeps the evidence", () => {
    const attention = attentionFor(
      held("validation_errors", {
        attempts: [attempt("validation_errors", ["question_1", "gone"])],
      }),
    );
    expect(attention?.title).toBe("The form rejected an answer");
    expect(attention?.evidence).toBe("what happened");
    expect(attention?.items.map((i) => i.where)).toEqual(["Why Acme?"]);
  });

  it("tells you to check for a confirmation whenever the form may have been sent", () => {
    for (const reason of [
      "unknown_outcome",
      "lease_expired",
      "challenge_timeout",
      "error",
    ] as const) {
      const attention = attentionFor(held(reason, { attempts: [attempt(reason)] }));
      expect(attention?.steps[0], reason).toMatch(/Check your email/);
    }
  });

  it("covers failed scoring, unknown reasons and applications that aren't held", () => {
    const detail = held("LlmRefusalError");
    expect(attentionTitle(detail.application)).toBe("Claude declined this one");
    expect(attentionTitle({ ...detail.application, fit: null })).toBe(
      "This job couldn't be scored",
    );
    expect(attentionTitle({ ...detail.application, history: [] })).toBe("Held for you to check");
    expect(attentionFor(held("toString"))?.title).toBe("Held for you to check");
    const ready = { ...detail.application, status: "ready_for_review" as const };
    expect(attentionFor({ ...detail, application: ready })).toBeNull();
  });
});
