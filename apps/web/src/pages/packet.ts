import {
  coverLetterText,
  type AnswerValue,
  type DocumentRevision,
  type FormQuestion,
  type JobRecord,
} from "@job-agent/core";

/** One copyable line of the assisted-mode packet. */
export interface PacketLine {
  key: string;
  label: string;
  value: string;
}

/** An answer value as the form wants it typed: option labels for choices, text otherwise. */
export function answerText(value: AnswerValue, question?: FormQuestion): string {
  if (value === null) return "";
  const values = Array.isArray(value) ? value : [value];
  return values
    .map((v) => question?.options.find((o) => o.value === v)?.label ?? v)
    .join(Array.isArray(value) ? "; " : "");
}

/**
 * The packet for applying by hand (docs/roadmap.md M6, assisted mode): every answer in form
 * order with the question's label, then the cover letter. File answers name the document to
 * upload; the PDFs themselves are downloaded from the review page.
 */
export function buildPacket(
  job: JobRecord,
  revision: DocumentRevision,
  questions: readonly FormQuestion[],
): { lines: PacketLine[]; text: string } {
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const lines: PacketLine[] = revision.answers.map((answer) => {
    const question = byKey.get(answer.key);
    const label = question?.label ?? answer.key;
    if (answer.source === "document") {
      return { key: answer.key, label, value: `(upload ${answerText(answer.value)})` };
    }
    return { key: answer.key, label, value: answerText(answer.value, question) };
  });
  const letter = revision.coverLetter === null ? null : coverLetterText(revision.coverLetter);
  const text = [
    `${job.title} at ${job.companyName}`,
    `Apply: ${job.applyUrl}`,
    "",
    ...lines.map((line) => `${line.label}: ${line.value}`),
    ...(letter === null ? [] : ["", "Cover letter:", letter]),
  ].join("\n");
  return { lines, text };
}
