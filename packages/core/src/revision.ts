import { z } from "zod";
import { ProposedAnswer } from "./answers.ts";
import { LlmStepMeta, LlmUsage } from "./evaluate.ts";
import { JobId } from "./job.ts";
import { IsoDateTime } from "./primitives.ts";
import { CoverLetter, FidelitySummary, TailoredResume } from "./tailoring.ts";

/** Who produced a revision: the tailor stage, or you editing in review. */
export const RevisionSource = z.enum(["pipeline", "user"]);
export type RevisionSource = z.infer<typeof RevisionSource>;

/** The parts of a document set a user revision changed; the rest is copied from `basedOn`. */
export const RevisionPart = z.enum(["cover_letter", "answers"]);
export type RevisionPart = z.infer<typeof RevisionPart>;

/** The object keys of one revision's files under the job's prefix (docs/data-model.md#s3-layout-artifacts-bucket). */
export const RevisionFiles = z.object({
  resumeJson: z.string(),
  resumePdf: z.string().nullable(),
  coverLetterTxt: z.string().nullable(),
  coverLetterPdf: z.string().nullable(),
  fidelityJson: z.string().nullable(),
});
export type RevisionFiles = z.infer<typeof RevisionFiles>;

/**
 * One immutable generation of tailored resume, cover letter and answers (docs/documents.md#revisions).
 * The structured content lives in the item so review needs one query; PDFs, the letter text and
 * the full fidelity report live in S3 under `rev-<n>/`.
 */
export const DocumentRevision = z.object({
  jobId: JobId,
  rev: z.number().int().positive(),
  source: RevisionSource,
  /** For user revisions: the revision the untouched parts were copied from. */
  basedOn: z.number().int().positive().nullable(),
  edited: z.array(RevisionPart),
  createdAt: IsoDateTime,
  resume: TailoredResume,
  coverLetter: CoverLetter.nullable(),
  answers: z.array(ProposedAnswer),
  /** `FormQuestions.hash` the answers were written against; null when no questions were known. */
  questionsHash: z.string().nullable(),
  fidelity: FidelitySummary.nullable(),
  resumePages: z.number().int().positive().nullable(),
  files: RevisionFiles,
  /** Provenance of each LLM step that ran for this revision, by step name. */
  steps: z.record(z.string(), LlmStepMeta),
  usage: LlmUsage,
  /** The regeneration feedback this revision was produced from, if any. */
  feedback: z.string().nullable(),
});
export type DocumentRevision = z.infer<typeof DocumentRevision>;

/** Answers an LLM drafted, for the review badge and the auto-approval policy. */
export function llmAnswerCount(revision: Pick<DocumentRevision, "answers">): number {
  return revision.answers.filter((a) => a.source === "llm").length;
}
