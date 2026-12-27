import {
  attemptMayHaveSubmitted,
  coverLetterText,
  type Application,
  type ApplicationDetail,
  type AttemptFailureReason,
  type DocumentRevision,
  type FidelityCheckId,
  type FidelityDocument,
  type FormQuestion,
} from "@job-agent/core";

/**
 * Why an application is held and what to do about it, in plain words. Everything here is derived
 * from what the API already returns (the fidelity report, the last runner attempt, the history),
 * so the review page can point at the exact line and offer the action that fixes it.
 */

/** Element ids on the review page that a fix button scrolls to. */
export const COVER_LETTER_FIELD_ID = "cover-letter-text";

export function answerRowId(key: string): string {
  return `answer-${key}`;
}

/** Where the fix happens on the review page. */
export type AttentionTarget =
  | { kind: "answer"; key: string }
  | { kind: "cover_letter" }
  /** The resume can't be edited by hand: it is regenerated with feedback. */
  | { kind: "regenerate" };

export interface AttentionItem {
  id: string;
  /** What is wrong: "May be overstated". */
  problem: string;
  /** Which line: "Resume summary", or the question's label. */
  where: string;
  quote: string | null;
  reasons: string[];
  target: AttentionTarget;
  /** You already changed the text this is about. */
  handled: boolean;
}

export interface Attention {
  /** One line for lists and the panel's heading. */
  title: string;
  explanation: string;
  /** What to do, when it isn't fixing the items one by one. */
  steps: string[];
  items: AttentionItem[];
  /** What the runner recorded, when it was the one that stopped. */
  evidence: string | null;
}

const CHECK_PROBLEM: Record<FidelityCheckId, string> = {
  unknown_experience: "Role not in your profile",
  missing_experience: "A role was left out",
  experience_order: "Roles are out of order",
  unknown_project: "Project not in your profile",
  unknown_education: "Education not in your profile",
  unknown_source: "Not backed by your profile",
  source_outside_section: "Backed by the wrong part of your profile",
  number_not_in_source: "A number isn't in your profile",
  unknown_skill: "Skill not in your profile",
  bullet_count: "Too few or too many bullets",
  text_too_long: "Too long",
  self_reference: "Doesn't sound like you",
  banned_punctuation: "Colon or dash",
  word_count: "Cover letter length",
  page_limit: "Resume is too long",
};

function checkReason(check: FidelityCheckId, message: string): string {
  if (check === "number_not_in_source") {
    const numbers = message.replace(/ (is|are) not in the cited sources$/, "");
    return `The profile entries behind this line don't mention ${numbers}.`;
  }
  if (check === "source_outside_section") {
    return "It's based on a profile entry that belongs to a different role or section.";
  }
  if (check === "unknown_source") return "It's based on a profile entry that doesn't exist.";
  return `${message.charAt(0).toUpperCase()}${message.slice(1)}.`;
}

const EXPERIENCE_PATH = /^(experience|projects)\[(\d+)\](?:\.bullets\[(\d+)\])?$/;
const SKILL_PATH = /^skills\[(\d+)\]\.skills\[(\d+)\]$/;
const PARAGRAPH_PATH = /^paragraphs\[(\d+)\]$/;

interface Located {
  where: string;
  quote: string | null;
  target: AttentionTarget;
  handled: boolean;
}

function locateResume(path: string, generated: DocumentRevision | null): Omit<Located, "handled"> {
  const target: AttentionTarget = { kind: "regenerate" };
  if (path === "summary") {
    return { where: "Resume summary", quote: generated?.resume.summary?.text ?? null, target };
  }
  const bullet = EXPERIENCE_PATH.exec(path);
  if (bullet !== null) {
    const [, section, entry, line] = bullet;
    const list = section === "projects" ? generated?.resume.projects : generated?.resume.experience;
    const quote =
      line === undefined ? null : (list?.[Number(entry)]?.bullets[Number(line)]?.text ?? null);
    return { where: section === "projects" ? "Resume project" : "Resume bullet", quote, target };
  }
  const skill = SKILL_PATH.exec(path);
  if (skill !== null) {
    const quote = generated?.resume.skills[Number(skill[1])]?.skills[Number(skill[2])] ?? null;
    return { where: "Resume skill", quote, target };
  }
  return { where: "Resume", quote: null, target };
}

function locateLetter(
  path: string,
  generated: DocumentRevision | null,
  latest: DocumentRevision | null,
): Located {
  const target: AttentionTarget = { kind: "cover_letter" };
  const before = generated?.coverLetter ?? null;
  const after = latest?.coverLetter ?? null;
  const paragraph = PARAGRAPH_PATH.exec(path);
  if (paragraph === null) {
    const changed =
      before !== null && after !== null && coverLetterText(before) !== coverLetterText(after);
    return { where: "Cover letter", quote: null, target, handled: changed };
  }
  const quote = before?.paragraphs[Number(paragraph[1])]?.text ?? null;
  return {
    where: "Cover letter",
    quote,
    target,
    handled:
      quote !== null && after !== null && !after.paragraphs.some((p) => p.text.includes(quote)),
  };
}

function locateAnswer(
  key: string,
  generated: DocumentRevision | null,
  latest: DocumentRevision | null,
  questions: readonly FormQuestion[],
): Located {
  const before = generated?.answers.find((a) => a.key === key)?.value ?? null;
  const after = latest?.answers.find((a) => a.key === key)?.value ?? null;
  const question = questions.find((q) => q.key === key);
  return {
    where: question?.label ?? "Form answer",
    quote: typeof before === "string" ? before : null,
    // The form's cover letter field follows the letter, so that is where it is edited.
    target:
      question?.category === "cover_letter" ? { kind: "cover_letter" } : { kind: "answer", key },
    handled: JSON.stringify(before) !== JSON.stringify(after),
  };
}

/** One item per flagged line, however many checks it failed. */
function fidelityItems(detail: ApplicationDetail): AttentionItem[] {
  const report = detail.fidelityReport;
  if (report === null) return [];
  const latest = detail.revisions.at(-1) ?? null;
  // Your edits copy the report, so it describes the last generated revision, not the latest.
  const generated = detail.revisions.findLast((r) => r.source === "pipeline") ?? latest;
  const findings: { document: FidelityDocument; path: string; problem: string; reason: string }[] =
    [
      ...report.issues.map((issue) => ({
        document: issue.document,
        path: issue.path,
        problem: CHECK_PROBLEM[issue.check],
        reason: checkReason(issue.check, issue.message),
      })),
      ...(report.judge?.lines ?? [])
        .filter((line) => line.verdict !== "supported")
        .map((line) => ({
          document: line.document,
          path: line.path,
          problem:
            line.verdict === "exaggerated" ? "May be overstated" : "Not backed by your profile",
          reason: line.reason,
        })),
    ];
  const items = new Map<string, AttentionItem>();
  for (const finding of findings) {
    const path = finding.path.replace(/^answers\./, "");
    const id = `${finding.document}:${path}`;
    const existing = items.get(id);
    if (existing !== undefined) {
      if (!existing.reasons.includes(finding.reason)) existing.reasons.push(finding.reason);
      continue;
    }
    const located: Located =
      finding.document === "resume"
        ? { ...locateResume(path, generated), handled: false }
        : finding.document === "cover_letter"
          ? locateLetter(path, generated, latest)
          : locateAnswer(path, generated, latest, detail.questions?.questions ?? []);
    items.set(id, { id, problem: finding.problem, reasons: [finding.reason], ...located });
  }
  return [...items.values()];
}

interface Explanation {
  title: string;
  explanation: string;
  steps: string[];
}

const APPLY_BY_HAND = "Or use Apply by hand to copy the answers into the form yourself.";
const CHECK_SENT =
  "Check your email and the employer's site for a confirmation before doing anything else.";
const NOT_SENT =
  "If it wasn't sent, tick the box under Decision and approve again. If it was, mark it as submitted on the application page.";

const RUNNER_REASON: Record<AttemptFailureReason, Explanation> = {
  form_changed: {
    title: "The application form changed",
    explanation:
      "The employer's form no longer matches the questions you reviewed, so nothing was sent.",
    steps: ["Regenerate to pick up the new form, then review it again.", APPLY_BY_HAND],
  },
  fill_failed: {
    title: "The form couldn't be filled in",
    explanation: "A field wouldn't take its answer, so nothing was sent.",
    steps: ["Check the answers listed here, then approve to try again.", APPLY_BY_HAND],
  },
  challenge_timeout: {
    title: "The form asked for a human check",
    explanation: "A captcha appeared and wasn't completed in time.",
    steps: [
      CHECK_SENT,
      NOT_SENT,
      "Stay near your Mac when it runs, so you can complete the check.",
    ],
  },
  verification_timeout: {
    title: "The form asked for an emailed code",
    explanation: "The code didn't arrive in time.",
    steps: [CHECK_SENT, NOT_SENT],
  },
  validation_errors: {
    title: "The form rejected an answer",
    explanation: "The employer's site reported errors, so the application wasn't accepted.",
    steps: ["Fix the answers listed here, then approve to try again.", APPLY_BY_HAND],
  },
  unknown_outcome: {
    title: "It may have been sent",
    explanation: "The runner clicked submit but couldn't tell whether it went through.",
    steps: [CHECK_SENT, NOT_SENT],
  },
  error: {
    title: "The runner hit an error",
    explanation: "Something went wrong while filling in the form.",
    steps: ["Approve to try again.", APPLY_BY_HAND],
  },
  lease_expired: {
    title: "The runner stopped responding",
    explanation: "It never reported back, so the application may or may not have been sent.",
    steps: [CHECK_SENT, NOT_SENT],
  },
};

const RETRY = "Regenerate to try again. The feedback box can say anything, such as “try again”.";

const PIPELINE_REASON: Record<string, Explanation> = {
  fidelity_failed: {
    title: "Some wording needs your check",
    explanation:
      "A claim in the generated text isn't clearly backed by your profile. Fix each one, or approve as is if it's true.",
    steps: [],
  },
  LlmRefusalError: {
    title: "Claude declined this one",
    explanation: "The model refused to work on this posting, so nothing was written.",
    steps: [RETRY, "Or apply on the employer's site and mark it as submitted."],
  },
  LlmOutputError: {
    title: "Writing the documents failed",
    explanation: "The model's output was unusable after several tries.",
    steps: [RETRY],
  },
  UnknownIdError: {
    title: "Writing the documents failed",
    explanation: "The draft referred to something that isn't in your profile.",
    steps: [RETRY],
  },
  SensitiveQuestionError: {
    title: "A sensitive question needs you",
    explanation:
      "The form asks something only you may answer, and it couldn't be separated from the rest.",
    steps: ["Apply on the employer's site and mark it as submitted, or skip it."],
  },
  TypstRenderError: {
    title: "The PDF couldn't be made",
    explanation: "The documents were written, but turning them into a PDF failed.",
    steps: [RETRY],
  },
};

const SCORING_FAILED: Explanation = {
  title: "This job couldn't be scored",
  explanation: "The model didn't return a usable score, so nothing was written for it.",
  steps: ["Regenerate to write the application anyway, or skip it."],
};

const FALLBACK: Explanation = {
  title: "Held for you to check",
  explanation: "It stopped before it was ready. The timeline has the recorded reason.",
  steps: [RETRY],
};

/** Every heading the panel can show; the user guide must explain each one. */
export const ATTENTION_TITLES: readonly string[] = [
  ...new Set(
    [
      ...Object.values(RUNNER_REASON),
      ...Object.values(PIPELINE_REASON),
      SCORING_FAILED,
      FALLBACK,
    ].map((e) => e.title),
  ),
];

/** The reason recorded when the application was last held. */
export function attentionReason(application: Application): string | null {
  return application.history.findLast((h) => h.to === "needs_attention")?.reason ?? null;
}

function explain(reason: string | null, scored: boolean): Explanation {
  if (reason === null) return FALLBACK;
  if (Object.hasOwn(RUNNER_REASON, reason)) return RUNNER_REASON[reason as AttemptFailureReason];
  const known = Object.hasOwn(PIPELINE_REASON, reason) ? PIPELINE_REASON[reason] : undefined;
  if (known === undefined) return FALLBACK;
  if (scored) return known;
  return SCORING_FAILED;
}

/** One line for the queue: why this application is held. */
export function attentionTitle(application: Application): string {
  return explain(attentionReason(application), application.fit !== null).title;
}

/** Everything the attention panel shows, or null when the application isn't held. */
export function attentionFor(detail: ApplicationDetail): Attention | null {
  const { application } = detail;
  if (application.status !== "needs_attention") return null;
  const reason = attentionReason(application);
  const base = explain(reason, application.fit !== null);
  if (reason === "fidelity_failed") {
    return { ...base, items: fidelityItems(detail), evidence: null };
  }
  const attempt = detail.attempts.at(-1);
  if (attempt?.reason !== reason) {
    return { ...base, items: [], evidence: null };
  }
  const latest = detail.revisions.at(-1) ?? null;
  const reviewed = detail.revisions.find((r) => r.rev === attempt.revision) ?? null;
  const items = attempt.fieldKeys.flatMap((key): AttentionItem[] => {
    // A field that isn't on the reviewed form has no answer here to jump to.
    if (latest?.answers.some((a) => a.key === key) !== true) return [];
    const problem = reason === "validation_errors" ? "Rejected by the form" : "Couldn't be filled";
    return [
      {
        id: `field:${key}`,
        problem,
        reasons: [],
        ...locateAnswer(key, reviewed, latest, detail.questions?.questions ?? []),
      },
    ];
  });
  const steps =
    reason === "error" && attemptMayHaveSubmitted(attempt) ? [CHECK_SENT, NOT_SENT] : base.steps;
  return { ...base, steps, items, evidence: attempt.evidence };
}

const FEEDBACK_MAX_CHARS = 2000;

/** Regeneration feedback naming every unhandled flagged line, so you don't have to write it. */
export function attentionFeedback(items: readonly AttentionItem[]): string {
  return items
    .filter((item) => !item.handled)
    .map((item) => {
      const quote = item.quote === null ? "" : ` "${item.quote}"`;
      return `${item.where}:${quote} ${item.reasons.join(" ")}`.trim();
    })
    .join("\n")
    .slice(0, FEEDBACK_MAX_CHARS);
}
