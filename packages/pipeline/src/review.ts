import {
  attemptMayHaveSubmitted,
  answerFromOpenQuestion,
  canTransition,
  coverLetterFromText,
  coverLetterText,
  emptyUsage,
  parseConfigFile,
  renderAnswerBank,
  transition,
  withAnswer,
  type Answer,
  type AnswerBank,
  type AnswerValue,
  type Application,
  type ApplicationStatus,
  type CoverLetter,
  type DocumentRevision,
  type FormQuestion,
  type Job,
  type JobId,
  type OpenQuestion,
  type Profile,
  type ProposedAnswer,
  type RevisionPart,
} from "@job-agent/core";
import { PreconditionFailedError, configKey, revisionFileKeys, type Store } from "@job-agent/store";
import { resolveAnswers, validateAnswerValue } from "./answers/resolve.ts";
import { loadPosting } from "./stages/posting.ts";

/**
 * Review actions (docs/pipeline.md#5-review): approve, regenerate, edit, and answer an open
 * question. Every status change goes through `transition()` with a conditional write; every
 * edit appends a `source: user` revision instead of touching the generated one.
 */

export type ReviewActionResult<T = { application: Application }> =
  | ({ outcome: "ok" } & T)
  | { outcome: "not_found" }
  | { outcome: "invalid"; from: ApplicationStatus; to: ApplicationStatus }
  | { outcome: "conflict" }
  /** The action is allowed by the state machine but refused by a rule; `reason` says which. */
  | { outcome: "blocked"; reason: string };

export interface ReviewDeps {
  store: Store;
  now: () => Date;
  /** Hands a job to the tailor queue (regenerate, promote). */
  enqueueTailor: (jobId: JobId) => Promise<void>;
  /** Renders an edited cover letter to PDF; null leaves the revision without one. */
  renderCoverLetter:
    ((profile: Profile, letter: CoverLetter, job: Job) => Promise<{ pdf: Uint8Array }>) | null;
  loadProfile: () => Promise<Profile>;
}

/** The statuses review acts on: a tailored application waiting for you, or one that needs a decision. */
export const REVIEWABLE_STATUSES: readonly ApplicationStatus[] = [
  "ready_for_review",
  "needs_attention",
];

/**
 * `ready_for_review → approved` (or from `needs_attention` after you looked at the report). Only
 * the latest revision can be approved, and never while an open question is unanswered.
 */
export async function approveApplication(
  deps: Pick<ReviewDeps, "store" | "now">,
  jobId: JobId,
  revision: number,
  confirmNotSubmitted = false,
): Promise<ReviewActionResult> {
  const app = await deps.store.applications.get(jobId);
  if (app === null) return { outcome: "not_found" };
  if (!canTransition(app.status, "approved")) {
    return { outcome: "invalid", from: app.status, to: "approved" };
  }
  if (app.revisions === 0) return { outcome: "blocked", reason: "no_revision" };
  if (revision !== app.revisions) return { outcome: "blocked", reason: "not_latest_revision" };
  if (app.openQuestionIds.length > 0) return { outcome: "blocked", reason: "open_questions" };
  // Once per job, ever (invariant 2): after an attempt that may have sent the form, approving
  // again is a duplicate unless you checked that it was not sent.
  const lastAttempt = (await deps.store.attempts.list(jobId)).at(-1);
  const unclear = lastAttempt !== undefined && attemptMayHaveSubmitted(lastAttempt);
  if (unclear && !confirmNotSubmitted) {
    return { outcome: "blocked", reason: "attempt_may_have_submitted" };
  }
  const next: Application = {
    ...transition(app, "approved", {
      at: deps.now().toISOString(),
      actor: "user",
      ...(unclear ? { reason: "you confirmed the earlier attempt did not submit" } : {}),
    }),
    approvedRevision: revision,
  };
  const saved = await deps.store.applications.save(next, app.status, app.revisions);
  return saved ? { outcome: "ok", application: next } : { outcome: "conflict" };
}

/** `→ tailoring` with your feedback stored for the next run, then the job is queued. */
export async function regenerateApplication(
  deps: Pick<ReviewDeps, "store" | "now" | "enqueueTailor">,
  jobId: JobId,
  feedback: string,
): Promise<ReviewActionResult> {
  const app = await deps.store.applications.get(jobId);
  if (app === null) return { outcome: "not_found" };
  if (!canTransition(app.status, "tailoring")) {
    return { outcome: "invalid", from: app.status, to: "tailoring" };
  }
  const next: Application = {
    ...transition(app, "tailoring", {
      at: deps.now().toISOString(),
      actor: "user",
      reason: "regenerate",
    }),
    feedback,
  };
  const saved = await deps.store.applications.save(next, app.status, app.revisions);
  if (!saved) return { outcome: "conflict" };
  await deps.enqueueTailor(jobId);
  return { outcome: "ok", application: next };
}

interface Edit {
  parts: RevisionPart[];
  letter?: CoverLetter;
  answers?: ProposedAnswer[];
}

/**
 * Appends a user revision copied from the latest one with the edited parts replaced. The
 * application's revision counter moves with it (conditionally), so two tabs can't both append
 * revision n.
 */
async function appendUserRevision(
  deps: Pick<ReviewDeps, "store" | "now">,
  app: Application,
  latest: DocumentRevision,
  edit: Edit,
  files: Partial<DocumentRevision["files"]>,
): Promise<ReviewActionResult<{ application: Application; revision: DocumentRevision }>> {
  const at = deps.now().toISOString();
  const rev = app.revisions + 1;
  const revision: DocumentRevision = {
    ...latest,
    rev,
    source: "user",
    basedOn: latest.rev,
    edited: edit.parts,
    createdAt: at,
    coverLetter: edit.letter ?? latest.coverLetter,
    answers: edit.answers ?? latest.answers,
    files: { ...latest.files, ...files },
    steps: {},
    usage: emptyUsage(),
    feedback: null,
  };
  if (!(await deps.store.revisions.put(revision))) return { outcome: "conflict" };
  const next: Application = {
    ...app,
    revisions: rev,
    openQuestionIds: revision.answers
      .filter((a) => a.source === "open")
      .map((a) => a.ref)
      .filter((ref): ref is string => ref !== null),
    updatedAt: at,
  };
  const saved = await deps.store.applications.save(next, app.status, app.revisions);
  return saved ? { outcome: "ok", application: next, revision } : { outcome: "conflict" };
}

async function reviewable(
  store: Store,
  jobId: JobId,
): Promise<
  | { ok: true; app: Application; latest: DocumentRevision }
  | { ok: false; result: ReviewActionResult<never> }
> {
  const app = await store.applications.get(jobId);
  if (app === null) return { ok: false, result: { outcome: "not_found" } };
  if (!REVIEWABLE_STATUSES.includes(app.status)) {
    return { ok: false, result: { outcome: "blocked", reason: `status_${app.status}` } };
  }
  const latest = await store.revisions.latest(jobId);
  if (latest === null) return { ok: false, result: { outcome: "blocked", reason: "no_revision" } };
  return { ok: true, app, latest };
}

/** The cover letter answers (textarea fields) carry the letter text; a file field keeps `cover_letter`. */
function withLetterText(
  answers: readonly ProposedAnswer[],
  questions: readonly FormQuestion[],
  text: string,
): ProposedAnswer[] {
  const byKey = new Map(questions.map((q) => [q.key, q]));
  return answers.map((answer) => {
    const question = byKey.get(answer.key);
    if (question?.category !== "cover_letter" || question.kind === "file") return answer;
    return { ...answer, value: text, source: "user", sourceIds: [], ref: null };
  });
}

/**
 * `PUT /applications/:jobId/cover-letter`: your text becomes a new revision (`source: user`),
 * its `.txt` is written, the PDF is rendered again when a renderer is available, and the
 * answers that carry the letter text follow it.
 */
export async function editCoverLetter(
  deps: ReviewDeps,
  jobId: JobId,
  text: string,
): Promise<ReviewActionResult<{ application: Application; revision: DocumentRevision }>> {
  const found = await reviewable(deps.store, jobId);
  if (!found.ok) return found.result;
  const { app, latest } = found;
  const letter = coverLetterFromText(text);
  const record = await deps.store.jobs.get(jobId);
  if (record === null) return { outcome: "not_found" };
  const rev = app.revisions + 1;
  const keys = revisionFileKeys(record, rev);
  const plain = coverLetterText(letter);
  await deps.store.objects.put(keys.coverLetterTxt, plain, {
    contentType: "text/plain; charset=utf-8",
  });
  let coverLetterPdf: string | null = null;
  if (deps.renderCoverLetter !== null) {
    const [profile, job] = await Promise.all([deps.loadProfile(), loadPosting(deps.store, record)]);
    const { pdf } = await deps.renderCoverLetter(profile, letter, job);
    await deps.store.objects.putBytes(keys.coverLetterPdf, pdf, "application/pdf");
    coverLetterPdf = keys.coverLetterPdf;
  }
  const questions = (await deps.store.formQuestions.get(jobId))?.questions ?? [];
  const answers = withLetterText(latest.answers, questions, plain);
  const parts: RevisionPart[] = answers.some((a, i) => a !== latest.answers[i])
    ? ["cover_letter", "answers"]
    : ["cover_letter"];
  return appendUserRevision(
    deps,
    app,
    latest,
    { parts, letter, answers },
    { coverLetterTxt: keys.coverLetterTxt, coverLetterPdf },
  );
}

/**
 * `PUT /applications/:jobId/answers`: each edited value is checked the way the resolver would
 * (choices must be real options, required questions can't be blank) and becomes `source: user`.
 * An edited answer to an open question unblocks approval for this job only; answering it in
 * the Questions page is what adds it to the bank.
 */
export async function editAnswers(
  deps: Pick<ReviewDeps, "store" | "now">,
  jobId: JobId,
  edits: readonly { key: string; value: AnswerValue }[],
): Promise<
  | ReviewActionResult<{ application: Application; revision: DocumentRevision }>
  | { outcome: "invalid_answers"; problems: { key: string; problem: string }[] }
> {
  const found = await reviewable(deps.store, jobId);
  if (!found.ok) return found.result;
  const { app, latest } = found;
  const questions = (await deps.store.formQuestions.get(jobId))?.questions ?? [];
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const problems: { key: string; problem: string }[] = [];
  const values = new Map<string, AnswerValue>();
  for (const edit of edits) {
    const question = byKey.get(edit.key);
    if (question === undefined) {
      problems.push({ key: edit.key, problem: "not a question on this form" });
      continue;
    }
    const problem = validateAnswerValue(question, edit.value);
    if (problem !== null) problems.push({ key: edit.key, problem });
    else values.set(edit.key, edit.value);
  }
  if (problems.length > 0) return { outcome: "invalid_answers", problems };
  const answers: ProposedAnswer[] = latest.answers.map((answer) =>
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
  return appendUserRevision(deps, app, latest, { parts: ["answers"], answers }, {});
}

export class AnswerBankConflictError extends Error {
  constructor() {
    super("answers.yaml changed while it was being updated; try again");
    this.name = "AnswerBankConflictError";
  }
}

/** The bank from the bucket with its ETag; the optimistic lock for the append. */
async function loadBank(store: Store): Promise<{ bank: AnswerBank; etag: string } | null> {
  const object = await store.objects.get(configKey("answers"));
  if (object === null) return null;
  const parsed = parseConfigFile("answers", object.body);
  if (!parsed.ok) throw new Error(`config/answers.yaml is invalid: ${parsed.issues.join("; ")}`);
  return { bank: parsed.value, etag: object.etag };
}

export type AnswerQuestionResult =
  | { outcome: "ok"; question: OpenQuestion; answer: Answer; reansweredJobIds: JobId[] }
  | { outcome: "not_found" }
  | { outcome: "already_answered"; question: OpenQuestion }
  | { outcome: "no_bank" };

/**
 * `POST /questions/:id/answer`: the answer joins `answers.yaml` in the bucket (a conditional
 * write), the question is marked answered, and every waiting application in review gets a new
 * revision with that one answer resolved from the bank, so it stops blocking approval.
 */
export async function answerOpenQuestion(
  deps: Pick<ReviewDeps, "store" | "now" | "loadProfile">,
  id: string,
  text: string,
): Promise<AnswerQuestionResult> {
  const question = await deps.store.openQuestions.get(id);
  if (question === null) return { outcome: "not_found" };
  if (question.status === "answered") return { outcome: "already_answered", question };
  const loaded = await loadBank(deps.store);
  if (loaded === null) return { outcome: "no_bank" };
  const answer = answerFromOpenQuestion(question, text);
  const bank = withAnswer(loaded.bank, answer);
  try {
    await deps.store.objects.put(configKey("answers"), renderAnswerBank(bank), {
      contentType: "application/yaml",
      ifMatch: loaded.etag,
    });
  } catch (error) {
    if (error instanceof PreconditionFailedError) throw new AnswerBankConflictError();
    throw error;
  }
  const at = deps.now().toISOString();
  const answered = (await deps.store.openQuestions.markAnswered(id, answer.id, at)) ?? question;

  const profile = await deps.loadProfile();
  const reanswered: JobId[] = [];
  for (const jobId of question.jobIds) {
    const result = await reanswer(deps, jobId, id, bank, profile);
    if (result) reanswered.push(jobId);
  }
  return { outcome: "ok", question: answered, answer, reansweredJobIds: reanswered };
}

/** One waiting application: the open answer is resolved again from the bank in a new revision. */
async function reanswer(
  deps: Pick<ReviewDeps, "store" | "now">,
  jobId: JobId,
  questionId: string,
  bank: AnswerBank,
  profile: Profile,
): Promise<boolean> {
  const found = await reviewable(deps.store, jobId);
  if (!found.ok) return false;
  const { app, latest } = found;
  const questions = (await deps.store.formQuestions.get(jobId))?.questions ?? [];
  const waiting = latest.answers.filter((a) => a.source === "open" && a.ref === questionId);
  if (waiting.length === 0) return false;
  const letter = latest.coverLetter === null ? null : coverLetterText(latest.coverLetter);
  const resolved = resolveAnswers({
    questions: questions.filter((q) => waiting.some((w) => w.key === q.key)),
    profile,
    bank,
    coverLetterText: letter,
  });
  const byKey = new Map(resolved.answers.map((a) => [a.key, a]));
  const answers = latest.answers.map((a) => byKey.get(a.key) ?? a);
  const result = await appendUserRevision(deps, app, latest, { parts: ["answers"], answers }, {});
  return result.outcome === "ok";
}
