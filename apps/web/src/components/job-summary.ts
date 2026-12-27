/** About three lines in the description card. */
export const SUMMARY_MAX_CHARS = 360;
const MIN_PARAGRAPH_CHARS = 60;

/** Headings that introduce the job itself, rather than the company or the benefits. */
const ROLE_HEADING =
  /^(about|the)?\s*(the|this|your)?\s*(role|job|position|opportunity|team|mission)\b|^(role|job|position) (overview|summary|description)|^(overview|summary)$|^what (you('ll| will)|we're about)|^why this role/i;
/** Sentences that describe the job when no heading marks it. */
const ROLE_SENTENCE =
  /\b(in this role|as an? [^.]{3,60}, you|you will|you'll|(is|are) (seeking|looking for|hiring)|we're (seeking|looking for|hiring)|the role|this role|this position)\b/i;

function clip(text: string): string {
  if (text.length <= SUMMARY_MAX_CHARS) return text;
  const cut = text.slice(0, SUMMARY_MAX_CHARS);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (sentence > SUMMARY_MAX_CHARS / 2) return cut.slice(0, sentence + 1);
  return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[,;:\s]+$/, "")}…`;
}

/**
 * A few lines of the posting's own words about the job, skipping the company introduction most
 * postings open with. No model involved: the paragraph after a heading like "About the role",
 * else the first one that reads like a description of the job, else the first real paragraph.
 */
export function summarizePosting(descriptionText: string): string | null {
  const lines = descriptionText
    .replace(/[\u2018\u2019]/g, "'")
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "");
  const isParagraph = (line: string) => line.length >= MIN_PARAGRAPH_CHARS && !/^[-•*]/.test(line);
  const heading = lines.findIndex((line) => line.length < 60 && ROLE_HEADING.test(line));
  const afterHeading =
    heading === -1 ? undefined : lines.slice(heading + 1, heading + 4).find(isParagraph);
  const paragraph =
    afterHeading ??
    lines.find((line) => isParagraph(line) && ROLE_SENTENCE.test(line)) ??
    lines.find(isParagraph) ??
    lines[0];
  return paragraph === undefined ? null : clip(paragraph);
}
