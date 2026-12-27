import {
  coverLetterText,
  fidelityFeedback,
  formHash,
  isoDay,
  llmAnswerCount,
  openQuestionId,
  resumePageLimit,
  documentProfile,
  summarizeFidelity,
  transition,
  type AnswerBank,
  type Application,
  type ApplicationStatus,
  type CoverLetter,
  type DocumentRevision,
  type FidelityIssue,
  type FidelityReport,
  type FidelitySummary,
  type FitScore,
  type Flags,
  type FormQuestion,
  type FormQuestions,
  type FormQuestionsSource,
  type Job,
  type JobId,
  type JobRecord,
  type JudgedLine,
  type LlmStepMeta,
  type LlmStepResult,
  type LlmUsage,
  type OpenQuestion,
  type Profile,
  type ProposedAnswer,
  type SearchPreferences,
  type SourcedText,
  type TailoredResume,
  MAX_BULLETS_PER_ROLE,
  MIN_BULLETS_PER_ROLE,
  addUsage,
  emptyUsage,
} from "@job-agent/core";
import {
  checkBudget,
  collectJudgeLines,
  type DraftedAnswers,
  type JudgeLine,
} from "@job-agent/llm";
import { questionsKey, revisionFileKeys, type Store } from "@job-agent/store";
import { resolveAnswers } from "../answers/resolve.ts";
import { checkAnswers, checkCoverLetter, checkPageLimit, checkResume } from "../fidelity/checks.ts";
import { silentLogger, type StageLogger } from "../log.ts";
import { autoApprovalDecision } from "./auto-approve.ts";
import { spendSnapshot, type SpendSnapshot } from "./evaluate.ts";
import { loadPosting } from "./posting.ts";

/** What an ATS adapter returns for a posting's application form; null when it can't know yet. */
export interface FetchedQuestions {
  source: FormQuestionsSource;
  questions: FormQuestion[];
  /** The ATS payload as received, kept as `questions.json` for debugging. */
  raw: unknown;
}
export type QuestionsFetcher = (job: Job) => Promise<FetchedQuestions | null>;

/** The LLM steps, injected so tests run with fakes and the stage never binds the SDK. */
export interface TailorSteps {
  tailor(input: {
    profile: Profile;
    job: Job;
    fit: FitScore | null;
    pageLimit: 1 | 2;
    feedback: readonly string[];
  }): Promise<LlmStepResult<TailoredResume>>;
  judge(input: {
    lines: readonly JudgeLine[];
    postingText: string | null;
  }): Promise<LlmStepResult<JudgedLine[]>>;
  coverLetter(input: {
    profile: Profile;
    job: Job;
    fit: FitScore | null;
    feedback: readonly string[];
  }): Promise<LlmStepResult<CoverLetter>>;
  answers(input: {
    profile: Profile;
    job: Job;
    questions: readonly FormQuestion[];
    feedback: readonly string[];
  }): Promise<LlmStepResult<DraftedAnswers>>;
}

export interface RenderedDocument {
  pdf: Uint8Array;
  pages: number;
}

/** PDF rendering, injected: `@job-agent/documents` in production, a stub in tests. */
export interface DocumentRenderer {
  resume(profile: Profile, resume: TailoredResume): Promise<RenderedDocument>;
  coverLetter(profile: Profile, letter: CoverLetter, job: Job): Promise<RenderedDocument>;
}

export interface TailorStageDeps {
  store: Store;
  profile: Profile;
  preferences: SearchPreferences;
  bank: AnswerBank;
  fetchQuestions: QuestionsFetcher;
  steps: TailorSteps;
  render: DocumentRenderer;
  now: () => Date;
  log?: StageLogger;
  budget: {
    limitUsd: number;
    /** What one application is expected to cost end to end (`estimateApplicationCostUsd`). */
    plannedUsd: number;
  };
}

export type TailorStageResult =
  | { outcome: "paused" }
  | { outcome: "missing"; jobId: JobId }
  | { outcome: "stale"; jobId: JobId; status: ApplicationStatus }
  | { outcome: "lost_race"; jobId: JobId }
  | { outcome: "budget_exhausted"; jobId: JobId; spend: SpendSnapshot }
  | {
      outcome: "ready_for_review";
      jobId: JobId;
      rev: number;
      usage: LlmUsage;
      spend: SpendSnapshot;
      fidelity: FidelitySummary;
      openQuestions: number;
      llmAnswers: number;
      autoApproved: boolean;
      autoApprovalReasons: string[];
    }
  | {
      outcome: "needs_attention";
      jobId: JobId;
      reason: string;
      /** The revision written for inspection when fidelity failed; null when no document exists. */
      rev: number | null;
      usage: LlmUsage;
    };

/** LLM failures a retry can't fix; the application goes to `needs_attention` with the error name. */
export const PERMANENT_TAILOR_ERRORS: ReadonlySet<string> = new Set([
  "LlmRefusalError",
  "LlmOutputError",
  "SensitiveQuestionError",
  "UnknownIdError",
  "TypstRenderError",
]);

/** Fidelity still failing after the regeneration (docs/pipeline.md#4-tailor). */
export const FIDELITY_FAILED_REASON = "fidelity_failed";

/** The total number of tailoring passes: the first, then one regeneration with the violations. */
export const MAX_FIDELITY_ATTEMPTS = 2;

/** A posting that asks for a cover letter gets one even when the form has no field for it. */
export const COVER_LETTER_REQUEST_PATTERN = /\bcover\s+letter\b/i;

/** Raised for a transient failure so the queue retries the message (then the DLQ alarms). */
export class TailorFailedError extends Error {
  readonly jobId: JobId;
  readonly kind: string;

  constructor(jobId: JobId, error: { kind: string; message: string }, options?: ErrorOptions) {
    super(`tailoring ${jobId} failed (${error.kind}): ${error.message}`, options);
    this.name = "TailorFailedError";
    this.jobId = jobId;
    this.kind = error.kind;
  }
}

export function wantsCoverLetter(questions: readonly FormQuestion[], job: Job): boolean {
  return (
    questions.some((q) => q.category === "cover_letter") ||
    COVER_LETTER_REQUEST_PATTERN.test(job.descriptionText)
  );
}

function errorInfo(error: unknown): { kind: string; message: string } {
  return error instanceof Error
    ? { kind: error.name, message: error.message }
    : { kind: "unknown", message: String(error) };
}

function metaOf(result: LlmStepResult<unknown>): LlmStepMeta {
  return {
    model: result.model,
    promptVersion: result.promptVersion,
    usage: result.usage,
    attempts: result.attempts,
    durationMs: result.durationMs,
  };
}

/**
 * Keeps at most MAX_BULLETS_PER_ROLE bullets per role, in the model's order (most relevant first).
 * The model sometimes returns one too many for a long role; dropping a cited bullet can never make
 * the resume untrue, so this is fixed here instead of costing a regeneration. Too few bullets
 * still fails `bullet_count`: adding one is the model's job.
 */
export function capBulletsPerRole(resume: TailoredResume): TailoredResume {
  if (resume.experience.every((entry) => entry.bullets.length <= MAX_BULLETS_PER_ROLE)) {
    return resume;
  }
  return {
    ...resume,
    experience: resume.experience.map((entry) =>
      entry.bullets.length <= MAX_BULLETS_PER_ROLE
        ? entry
        : { ...entry, bullets: entry.bullets.slice(0, MAX_BULLETS_PER_ROLE) },
    ),
  };
}

/**
 * The resume with its least important bullet removed, or null when nothing more may go: the last
 * bullet of the last project first (an emptied project goes with it), then the last bullet of the
 * oldest role that has more than MIN_BULLETS_PER_ROLE. Work experience outlasts optional projects.
 */
export function dropLeastImportantBullet(resume: TailoredResume): TailoredResume | null {
  const project = resume.projects.at(-1);
  if (project !== undefined) {
    const kept = resume.projects.slice(0, -1);
    const bullets = project.bullets.slice(0, -1);
    return {
      ...resume,
      projects: bullets.length === 0 ? kept : [...kept, { ...project, bullets }],
    };
  }
  const oldest = resume.experience.findLastIndex((e) => e.bullets.length > MIN_BULLETS_PER_ROLE);
  if (oldest === -1) return null;
  return {
    ...resume,
    experience: resume.experience.map((entry, i) =>
      i === oldest ? { ...entry, bullets: entry.bullets.slice(0, -1) } : entry,
    ),
  };
}

/**
 * Renders the resume, dropping bullets until it fits the page limit. Like the bullet cap, removing
 * a cited line can't make the resume untrue and costs no LLM call. A resume that still doesn't fit
 * with nothing left to drop is returned over the limit and fails `page_limit`.
 */
export async function renderToFit(
  render: (resume: TailoredResume) => Promise<RenderedDocument>,
  resume: TailoredResume,
  pageLimit: number,
): Promise<{ resume: TailoredResume; rendered: RenderedDocument; dropped: number }> {
  let current = resume;
  let rendered = await render(current);
  let dropped = 0;
  while (rendered.pages > pageLimit) {
    const shorter = dropLeastImportantBullet(current);
    if (shorter === null) break;
    current = shorter;
    rendered = await render(current);
    dropped += 1;
  }
  return { resume: current, rendered, dropped };
}

/** Every verdict and issue for one document, as feedback lines for its regeneration. */
function feedbackFor(report: FidelityReport, document: FidelityIssue["document"]): string[] {
  return fidelityFeedback({
    ...report,
    issues: report.issues.filter((i) => i.document === document),
    judge:
      report.judge === null
        ? null
        : { ...report.judge, lines: report.judge.lines.filter((l) => l.document === document) },
  });
}

function failingDocuments(report: FidelityReport): Set<FidelityIssue["document"]> {
  const failing = new Set<FidelityIssue["document"]>();
  for (const issue of report.issues) failing.add(issue.document);
  for (const line of report.judge?.lines ?? []) {
    if (line.verdict !== "supported") failing.add(line.document);
  }
  return failing;
}

function toOpenQuestion(question: FormQuestion, jobId: JobId, at: string): OpenQuestion {
  return {
    id: openQuestionId(question),
    label: question.label,
    description: question.description,
    kind: question.kind,
    options: question.options,
    category: question.category,
    required: question.required,
    status: "open",
    jobIds: [jobId],
    firstJobId: jobId,
    createdAt: at,
    answeredAt: null,
    answerId: null,
  };
}

/**
 * Fills the LLM candidates with their drafts. A question the model left empty (the profile can't
 * answer it truthfully) becomes an open question for you when it is required, and stays blank
 * when it isn't.
 */
function mergeDrafts(
  answers: readonly ProposedAnswer[],
  drafted: DraftedAnswers,
  questions: readonly FormQuestion[],
): ProposedAnswer[] {
  const byKey = new Map(questions.map((q) => [q.key, q]));
  return answers.map((answer) => {
    if (answer.source !== "llm") return answer;
    const draft: SourcedText | undefined = drafted[answer.key];
    if (draft !== undefined) return { ...answer, value: draft.text, sourceIds: draft.sourceIds };
    const question = byKey.get(answer.key);
    return question?.required === true
      ? { ...answer, source: "open", value: null, ref: openQuestionId(question) }
      : { ...answer, source: "blank", value: null };
  });
}

/**
 * The tailor stage for one job (docs/pipeline.md#4-tailor). Acts only on a `tailoring`
 * application. Fetches the form, tailors the resume, writes a cover letter when wanted and drafts
 * the free-text answers; runs the deterministic fidelity checks and the LLM judge; regenerates
 * only the failing documents once with the violations as feedback; renders the PDFs; then
 * appends a `DocumentRevision` and moves the application to `ready_for_review` (or to
 * `needs_attention` with the revision kept for inspection when fidelity still fails).
 */
export async function runTailor(jobId: JobId, deps: TailorStageDeps): Promise<TailorStageResult> {
  const { store, profile } = deps;
  const log = deps.log ?? silentLogger;
  const flags = await store.flags.get();
  if (!flags.pipelineEnabled) {
    log.warn("pipeline paused: tailor skipped", { jobId });
    return { outcome: "paused" };
  }

  const app = await store.applications.get(jobId);
  const record = await store.jobs.get(jobId);
  if (app === null || record === null) {
    log.error("job or application missing", {
      jobId,
      hasApp: app !== null,
      hasJob: record !== null,
    });
    return { outcome: "missing", jobId };
  }
  if (app.status !== "tailoring") {
    log.info("not tailoring any more: dropping", { jobId, status: app.status });
    return { outcome: "stale", jobId, status: app.status };
  }

  const now = deps.now();
  const at = now.toISOString();
  const day = isoDay(now);
  const spent = await store.counters.llmSpend(day);
  if (
    checkBudget(spent.costUsd, deps.budget.plannedUsd, deps.budget.limitUsd).status === "exceeded"
  ) {
    const spend = spendSnapshot(day, spent.costUsd, deps.budget.limitUsd);
    log.warn("daily LLM budget exhausted: leaving the job for a later run", { jobId, ...spend });
    return { outcome: "budget_exhausted", jobId, spend };
  }

  const job = await loadPosting(store, record);
  const fetched = await fetchQuestions(deps, job);
  const questions = fetched?.questions ?? [];
  if (fetched !== null) {
    const formQuestions: FormQuestions = {
      jobId,
      source: fetched.source,
      fetchedAt: at,
      hash: formHash(questions),
      questions,
    };
    await store.formQuestions.put(formQuestions);
    await store.objects.put(questionsKey(record), JSON.stringify(fetched.raw), {
      contentType: "application/json",
    });
  }
  log.info("form questions", {
    jobId,
    source: fetched?.source ?? null,
    count: questions.length,
    categories: Object.fromEntries(
      questions.map((q) => q.category).map((c, _, all) => [c, all.filter((x) => x === c).length]),
    ),
  });

  const steps: Record<string, LlmStepMeta> = {};
  let usage = emptyUsage();
  const recorded = { calls: 0 };
  const llm = async <T>(
    name: string,
    run: () => Promise<LlmStepResult<T>>,
  ): Promise<LlmStepResult<T>> => {
    const result = await run();
    steps[name in steps ? `${name}#2` : name] = metaOf(result);
    usage = addUsage(usage, result.usage);
    recorded.calls += result.attempts;
    await store.counters.addLlmSpend(day, result.usage.costUsd, result.attempts);
    return result;
  };

  const userFeedback = app.feedback === null ? [] : [app.feedback];
  const pageLimit = resumePageLimit(profile, now);
  // Projects kept out of documents are hidden from the resume and letter steps, and citing one fails.
  const forDocuments = documentProfile(profile);
  const postingText = job.descriptionText;
  const letterWanted = wantsCoverLetter(questions, job);
  // Which questions the LLM may draft doesn't depend on the letter; the final resolution below does.
  const resolved = resolveAnswers({ questions, profile, bank: deps.bank, coverLetterText: null });

  let resume: TailoredResume | undefined;
  let rendered: RenderedDocument | undefined;
  let letter: CoverLetter | null = null;
  let drafted: DraftedAnswers = {};
  let verdicts: JudgedLine[] = [];
  let judgeModel: string | null = null;
  let report: FidelityReport | undefined;

  try {
    let regenerate = new Set<FidelityIssue["document"]>(["resume", "cover_letter", "answers"]);
    for (let attempt = 1; attempt <= MAX_FIDELITY_ATTEMPTS; attempt++) {
      const previous = report;
      const feedback = (document: FidelityIssue["document"]) =>
        previous === undefined
          ? userFeedback
          : [...userFeedback, ...feedbackFor(previous, document)];

      if (regenerate.has("resume")) {
        const capped = capBulletsPerRole(
          (
            await llm("tailor-resume", () =>
              deps.steps.tailor({
                profile: forDocuments,
                job,
                fit: app.fit,
                pageLimit,
                feedback: feedback("resume"),
              }),
            )
          ).output,
        );
        const fitted = await renderToFit((r) => deps.render.resume(profile, r), capped, pageLimit);
        ({ resume, rendered } = fitted);
        if (fitted.dropped > 0) {
          log.info("resume trimmed to fit", { jobId, attempt, dropped: fitted.dropped });
        }
      }
      if (letterWanted && regenerate.has("cover_letter")) {
        letter = (
          await llm("cover-letter", () =>
            deps.steps.coverLetter({
              profile: forDocuments,
              job,
              fit: app.fit,
              feedback: feedback("cover_letter"),
            }),
          )
        ).output;
      }
      if (resolved.llm.length > 0 && regenerate.has("answers")) {
        drafted = (
          await llm("answer-questions", () =>
            deps.steps.answers({
              profile,
              job,
              questions: resolved.llm,
              feedback: feedback("answers"),
            }),
          )
        ).output;
      }
      if (resume === undefined || rendered === undefined) throw new Error("no resume produced");

      const issues: FidelityIssue[] = [
        ...checkResume(resume, forDocuments),
        ...checkPageLimit(rendered.pages, pageLimit),
        ...(letter === null ? [] : checkCoverLetter(letter, forDocuments, { postingText })),
        ...checkAnswers(mergeDrafts(resolved.answers, drafted, questions), questions, profile, {
          postingText,
        }),
      ];

      if (issues.length === 0) {
        const lines = collectJudgeLines(profile, {
          resume,
          coverLetter: letter,
          answers: drafted,
        }).filter((line) => regenerate.has(documentOf(line.path)));
        if (lines.length > 0) {
          const kept = verdicts.filter((v) => !regenerate.has(v.document));
          const fresh = await llm("verify-fidelity", () =>
            deps.steps.judge({ lines, postingText }),
          );
          verdicts = [...kept, ...fresh.output];
          judgeModel = fresh.model;
        }
      }
      report = {
        attempt,
        issues,
        judge: judgeModel === null ? null : { model: judgeModel, lines: verdicts },
        passed: issues.length === 0 && verdicts.every((v) => v.verdict === "supported"),
      };
      if (report.passed) break;
      regenerate = failingDocuments(report);
      log.warn("fidelity failed", {
        jobId,
        attempt,
        issues: issues.map((i) => `${i.document}:${i.check}`),
        verdicts: verdicts.filter((v) => v.verdict !== "supported").length,
        regenerate: [...regenerate],
      });
    }
  } catch (error) {
    const info = errorInfo(error);
    if (!PERMANENT_TAILOR_ERRORS.has(info.kind))
      throw new TailorFailedError(jobId, info, { cause: error });
    const next = transition(app, "needs_attention", { at, actor: "system", reason: info.kind });
    if (!(await store.applications.save(next, "tailoring", app.revisions))) {
      return { outcome: "lost_race", jobId };
    }
    log.warn("tailoring failed permanently: needs attention", { jobId, kind: info.kind });
    return { outcome: "needs_attention", jobId, reason: info.kind, rev: null, usage };
  }
  if (resume === undefined || rendered === undefined || report === undefined) {
    throw new TailorFailedError(jobId, { kind: "internal", message: "tailoring produced nothing" });
  }

  const final = resolveAnswers({
    questions,
    profile,
    bank: deps.bank,
    coverLetterText: letter === null ? null : coverLetterText(letter),
  });
  const answers = mergeDrafts(final.answers, drafted, questions);
  const declined = questions.filter((q) =>
    answers.some((a) => a.key === q.key && a.source === "open" && !final.open.includes(q)),
  );

  // Open questions: create or attach, and remember them on the application.
  const openIds: string[] = [];
  for (const question of [...final.open, ...declined]) {
    const stored = await store.openQuestions.ask(toOpenQuestion(question, jobId, at));
    openIds.push(stored.id);
  }

  // Files, then the revision item, then the application: each later step is conditional.
  const rev = app.revisions + 1;
  const keys = revisionFileKeys(record, rev);
  const letterPdf = letter === null ? null : await renderLetter(deps, letter, job);
  await store.objects.put(keys.resumeJson, JSON.stringify(resume), {
    contentType: "application/json",
  });
  await store.objects.putBytes(keys.resumePdf, rendered.pdf, "application/pdf");
  if (letter !== null && letterPdf !== null) {
    await store.objects.put(keys.coverLetterTxt, coverLetterText(letter), {
      contentType: "text/plain; charset=utf-8",
    });
    await store.objects.putBytes(keys.coverLetterPdf, letterPdf.pdf, "application/pdf");
  }
  await store.objects.put(keys.fidelityJson, JSON.stringify(report), {
    contentType: "application/json",
  });

  const fidelity = summarizeFidelity(report);
  const revision: DocumentRevision = {
    jobId,
    rev,
    source: "pipeline",
    basedOn: null,
    edited: [],
    createdAt: at,
    resume,
    coverLetter: letter,
    answers,
    questionsHash: fetched === null ? null : formHash(questions),
    fidelity,
    resumePages: rendered.pages,
    files: {
      resumeJson: keys.resumeJson,
      resumePdf: keys.resumePdf,
      coverLetterTxt: letter === null ? null : keys.coverLetterTxt,
      coverLetterPdf: letter === null ? null : keys.coverLetterPdf,
      fidelityJson: keys.fidelityJson,
    },
    steps,
    usage,
    feedback: app.feedback,
  };
  if (!(await store.revisions.put(revision))) {
    log.warn("revision already exists: another worker won", { jobId, rev });
    return { outcome: "lost_race", jobId };
  }

  const base: Application = {
    ...app,
    revisions: rev,
    feedback: null,
    openQuestionIds: openIds,
  };
  if (!report.passed) {
    const next = transition(base, "needs_attention", {
      at,
      actor: "system",
      reason: FIDELITY_FAILED_REASON,
    });
    if (!(await store.applications.save(next, "tailoring", app.revisions))) {
      return { outcome: "lost_race", jobId };
    }
    log.warn("fidelity failed after regeneration: needs attention", { jobId, rev, ...fidelity });
    return { outcome: "needs_attention", jobId, reason: FIDELITY_FAILED_REASON, rev, usage };
  }

  let next = transition(base, "ready_for_review", { at, actor: "system" });
  const decision = await decideAutoApproval(deps, {
    flags,
    fit: app.fit,
    revision,
    questionsSource: fetched?.source ?? null,
    openQuestionCount: openIds.length,
    record,
    now,
  });
  if (decision.approve) {
    next = {
      ...transition(next, "approved", { at, actor: "auto_policy", reason: "auto-approval policy" }),
      approvedRevision: rev,
    };
  }
  if (!(await store.applications.save(next, "tailoring", app.revisions))) {
    return { outcome: "lost_race", jobId };
  }

  const total = await store.counters.llmSpend(day);
  const spend = spendSnapshot(day, total.costUsd, deps.budget.limitUsd);
  const llmAnswers = llmAnswerCount(revision);
  log.info("ready for review", {
    jobId,
    rev,
    pages: rendered.pages,
    coverLetter: letter !== null,
    openQuestions: openIds.length,
    llmAnswers,
    autoApproved: decision.approve,
    costUsd: usage.costUsd,
    calls: recorded.calls,
    ...fidelity,
    ...spend,
  });
  return {
    outcome: "ready_for_review",
    jobId,
    rev,
    usage,
    spend,
    fidelity,
    openQuestions: openIds.length,
    llmAnswers,
    autoApproved: decision.approve,
    autoApprovalReasons: decision.approve ? [] : decision.reasons,
  };
}

function documentOf(path: string): FidelityIssue["document"] {
  if (path.startsWith("cover_letter:")) return "cover_letter";
  if (path.startsWith("answers:")) return "answers";
  return "resume";
}

/** A failure to reach the ATS is transient: the message is retried. */
async function fetchQuestions(deps: TailorStageDeps, job: Job): Promise<FetchedQuestions | null> {
  try {
    return await deps.fetchQuestions(job);
  } catch (error) {
    throw new TailorFailedError(job.id, errorInfo(error), { cause: error });
  }
}

async function renderLetter(
  deps: TailorStageDeps,
  letter: CoverLetter,
  job: Job,
): Promise<RenderedDocument> {
  try {
    return await deps.render.coverLetter(deps.profile, letter, job);
  } catch (error) {
    throw new TailorFailedError(job.id, errorInfo(error), { cause: error });
  }
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

async function decideAutoApproval(
  deps: TailorStageDeps,
  input: {
    flags: Flags;
    fit: FitScore | null;
    revision: DocumentRevision;
    questionsSource: FormQuestionsSource | null;
    openQuestionCount: number;
    record: JobRecord;
    now: Date;
  },
): Promise<ReturnType<typeof autoApprovalDecision>> {
  const { autonomy } = deps.preferences;
  if (autonomy.mode !== "auto_submit") return { approve: false, reasons: ["mode_review_all"] };
  const day = isoDay(input.now);
  const since = new Date(input.now.getTime() - THIRTY_DAYS_MS).toISOString();
  const [today, company] = await Promise.all([
    deps.store.counters.submissions(day),
    deps.store.counters.companySubmissionsSince(input.record.ats, input.record.companyToken, since),
  ]);
  return autoApprovalDecision({
    preferences: deps.preferences,
    flags: input.flags,
    fit: input.fit,
    revision: input.revision,
    questionsSource: input.questionsSource,
    openQuestionCount: input.openQuestionCount,
    // M7 records submission attempts; until then there is no adapter history and nothing auto-approves.
    adapterSuccessRate: null,
    llmDraftsTrusted: false,
    caps: {
      dailyRemaining: autonomy.dailySubmissionCap - today,
      companyRemaining: autonomy.perCompanyCapPer30Days - company,
    },
  });
}
