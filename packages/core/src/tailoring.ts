import { z } from "zod";

/**
 * Generated documents and the fidelity contract (docs/documents.md, docs/llm.md#tailor-resume).
 * Every generated line carries the profile ids it came from; the checks and the review screen
 * depend on that.
 */

/** One generated line and the profile entries it was written from. */
export const SourcedText = z.object({
  text: z.string().min(1),
  sourceIds: z.array(z.string().min(1)),
});
export type SourcedText = z.infer<typeof SourcedText>;

/** A resume line must cite at least one source; a cover-letter paragraph about the company may cite none. */
const ResumeLine = SourcedText.extend({ sourceIds: z.array(z.string().min(1)).min(1) });

export const MAX_BULLETS_PER_ROLE = 5;
export const MIN_BULLETS_PER_ROLE = 2;
export const MAX_SUMMARY_CHARS = 600;
export const MAX_BULLET_CHARS = 300;

export const TailoredResume = z.object({
  /** From the profile's summaries and facts; null leaves the section out. */
  summary: ResumeLine.nullable(),
  experience: z.array(
    z.object({
      /** Must exist in `profile.experience`; the renderer copies title, company and dates by id. */
      experienceId: z.string().min(1),
      /** `sourceIds` are bullet ids of THAT experience: no moving achievements between jobs. */
      bullets: z.array(ResumeLine),
    }),
  ),
  projects: z.array(
    z.object({
      projectId: z.string().min(1),
      bullets: z.array(ResumeLine),
    }),
  ),
  /** Every skill must exist in the profile (skills, bullet tags or bullet text). */
  skills: z.array(z.object({ name: z.string().min(1), skills: z.array(z.string().min(1)) })),
  educationIds: z.array(z.string().min(1)),
  /** Posting requirements the resume covers, shown in review. */
  requirementsAddressed: z.array(z.string()),
});
export type TailoredResume = z.infer<typeof TailoredResume>;

/** Plain text is canonical; the PDF is rendered from the same paragraphs (docs/documents.md#cover-letters). */
export const CoverLetter = z.object({ paragraphs: z.array(SourcedText).min(1) });
export type CoverLetter = z.infer<typeof CoverLetter>;

export const COVER_LETTER_MIN_WORDS = 150;
export const COVER_LETTER_MAX_WORDS = 320;

export function coverLetterText(letter: CoverLetter): string {
  return letter.paragraphs.map((p) => p.text.trim()).join("\n\n");
}

export function wordCount(text: string): number {
  const words = text
    .trim()
    .split(/\s+/)
    .filter((w) => w !== "");
  return words.length;
}

/** A user's edited letter back into paragraphs: blank-line separated, no sources (they wrote it). */
export function coverLetterFromText(text: string): CoverLetter {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, " ").trim())
    .filter((p) => p !== "")
    .map((p) => ({ text: p, sourceIds: [] }));
  return CoverLetter.parse({ paragraphs });
}

// ---- Fidelity ------------------------------------------------------------------------------

export const FidelityDocument = z.enum(["resume", "cover_letter", "answers"]);
export type FidelityDocument = z.infer<typeof FidelityDocument>;

/** The deterministic checks (docs/llm.md#verify-fidelity), one id each so tests can be exhaustive. */
export const FidelityCheckId = z.enum([
  "unknown_experience",
  "missing_experience",
  "experience_order",
  "unknown_project",
  "unknown_education",
  "unknown_source",
  "source_outside_section",
  "number_not_in_source",
  "unknown_skill",
  "bullet_count",
  "text_too_long",
  "self_reference",
  "banned_punctuation",
  "word_count",
  "page_limit",
]);
export type FidelityCheckId = z.infer<typeof FidelityCheckId>;

export const FidelityIssue = z.object({
  check: FidelityCheckId,
  document: FidelityDocument,
  /** Where in the document, e.g. `experience[0].bullets[2]`, `paragraphs[1]`, `answers.question_1`. */
  path: z.string(),
  message: z.string(),
});
export type FidelityIssue = z.infer<typeof FidelityIssue>;

export const JudgeVerdict = z.enum(["supported", "exaggerated", "unsupported"]);
export type JudgeVerdict = z.infer<typeof JudgeVerdict>;

/** The LLM judge's verdict on one generated line. */
export const JudgedLine = z.object({
  document: FidelityDocument,
  path: z.string(),
  verdict: JudgeVerdict,
  reason: z.string(),
});
export type JudgedLine = z.infer<typeof JudgedLine>;

/** The full report saved as `fidelity.json`; `passed` means no issue and no verdict other than `supported`. */
export const FidelityReport = z.object({
  /** 1 for the first tailoring run, 2 after the regeneration with violations as feedback. */
  attempt: z.number().int().positive(),
  issues: z.array(FidelityIssue),
  /** Null when the deterministic checks already failed, so the judge never ran. */
  judge: z.object({ model: z.string(), lines: z.array(JudgedLine) }).nullable(),
  passed: z.boolean(),
});
export type FidelityReport = z.infer<typeof FidelityReport>;

/** What the revision item keeps of the report; the full report lives in S3. */
export const FidelitySummary = z.object({
  passed: z.boolean(),
  attempt: z.number().int().positive(),
  issueCount: z.number().int().nonnegative(),
  exaggerated: z.number().int().nonnegative(),
  unsupported: z.number().int().nonnegative(),
});
export type FidelitySummary = z.infer<typeof FidelitySummary>;

export function summarizeFidelity(report: FidelityReport): FidelitySummary {
  const lines = report.judge?.lines ?? [];
  return {
    passed: report.passed,
    attempt: report.attempt,
    issueCount: report.issues.length,
    exaggerated: lines.filter((l) => l.verdict === "exaggerated").length,
    unsupported: lines.filter((l) => l.verdict === "unsupported").length,
  };
}

/** The violations as feedback lines for the regeneration prompt. */
export function fidelityFeedback(report: FidelityReport): string[] {
  return [
    ...report.issues.map((i) => `${i.document} ${i.path}: ${i.message}`),
    ...(report.judge?.lines ?? [])
      .filter((l) => l.verdict !== "supported")
      .map((l) => `${l.document} ${l.path}: ${l.verdict}: ${l.reason}`),
  ];
}
