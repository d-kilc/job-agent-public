import { z } from "zod";
import { stableHash } from "./hash.ts";
import { JobId } from "./job.ts";
import { IsoDateTime } from "./primitives.ts";

/**
 * Application-form questions, normalised from any ATS (docs/data-model.md#entities). Known
 * before a browser opens for Greenhouse; captured by the runner's inspect mode elsewhere.
 */

export const QuestionKind = z.enum([
  "text",
  "textarea",
  "select",
  "multiselect",
  "checkbox",
  "file",
  "location",
  "number",
]);
export type QuestionKind = z.infer<typeof QuestionKind>;

/**
 * What a question is about, decided by code from its key and label. The category drives the
 * answer resolution order (docs/llm.md#answer-questions): `eeo`, `attestation` and
 * `authorization` are never answered by an LLM.
 */
export const QuestionCategory = z.enum([
  /** Name, email, phone, links, location, current company: mapped from the profile. */
  "standard",
  "resume",
  "cover_letter",
  /** Voluntary self-identification: gender, race, veteran, disability. */
  "eeo",
  /** Legal attestations, consents, certifications of truth. */
  "attestation",
  /** Work authorization and visa sponsorship. */
  "authorization",
  "custom",
]);
export type QuestionCategory = z.infer<typeof QuestionCategory>;

export const QuestionOption = z.object({ label: z.string(), value: z.string() });
export type QuestionOption = z.infer<typeof QuestionOption>;

export const FormQuestion = z.object({
  /** The field name the form posts (Greenhouse: `questions[].fields[].name`). Unique per form. */
  key: z.string().min(1),
  label: z.string(),
  description: z.string().nullable(),
  required: z.boolean(),
  kind: QuestionKind,
  /** Empty unless the question offers choices. */
  options: z.array(QuestionOption),
  category: QuestionCategory,
  maxLength: z.number().int().positive().nullable(),
});
export type FormQuestion = z.infer<typeof FormQuestion>;

export const FormQuestionsSource = z.enum(["api", "inspect"]);
export type FormQuestionsSource = z.infer<typeof FormQuestionsSource>;

export const FormQuestions = z.object({
  jobId: JobId,
  source: FormQuestionsSource,
  fetchedAt: IsoDateTime,
  /** `formHash(questions)`: a changed form is noticed before submission. */
  hash: z.string().min(1),
  questions: z.array(FormQuestion),
});
export type FormQuestions = z.infer<typeof FormQuestions>;

/** Hash of what matters for filling the form: keys, labels, kinds, required flags and options. */
export function formHash(questions: readonly FormQuestion[]): string {
  return stableHash(
    questions.map((q) => [
      q.key,
      normalizeLabel(q.label),
      q.kind,
      q.required,
      q.options.map((o) => o.value),
    ]),
  );
}

// ---- Classification ------------------------------------------------------------------------

const STANDARD_KEYS = new Set([
  "first_name",
  "last_name",
  "name",
  "full_name",
  "email",
  "phone",
  "location",
  "candidate_location",
  "current_company",
  "company",
  "linkedin_profile",
  "linkedin",
  "website",
  "github",
  "portfolio",
]);

const EEO_PATTERNS = [
  /\bgender\b/,
  /\bsex\b/,
  /\brace\b/,
  /\bethnicit/,
  /\bhispanic\b/,
  /\blatino\b/,
  /\bveteran\b/,
  /\bdisabilit/,
  /\bself identif/,
  /\bdemographic/,
  /\bpronoun/,
  /\bsexual orientation\b/,
  /\btransgender\b/,
];

const AUTHORIZATION_PATTERNS = [
  /\bauthori[sz]ed to work\b/,
  /\bwork authori[sz]ation\b/,
  /\beligible to work\b/,
  /\bright to work\b/,
  /\bsponsor/,
  /\bvisa\b/,
  /\bimmigration\b/,
  /\bcitizen/,
  /\bsecurity clearance\b/,
];

const ATTESTATION_PATTERNS = [
  /\bcertif(y|ied|ication)\b/,
  /\bi (confirm|agree|acknowledge|consent|attest|declare)\b/,
  /\bconsent\b/,
  /\bprivacy (policy|notice|statement)\b/,
  /\bterms (of|and)\b/,
  /\btrue and (complete|correct|accurate)\b/,
  /\bbackground check\b/,
  /\bnon ?compete\b/,
  /\bage of 18\b|\bat least 18\b|\bover 18\b|\b18 years\b/,
  /\bcriminal\b|\bconvicted\b|\bfelony\b/,
  /\bpreviously (worked|been employed)\b|\bformer (employee|employer)\b/,
  /\bcurrently employed by\b/,
  /\bconflict of interest\b/,
];

const COVER_LETTER_PATTERNS = [/\bcover letter\b/];
const RESUME_PATTERNS = [/\bresume\b/, /\bcv\b/, /\bcurriculum vitae\b/];

/** Lower-case text with punctuation folded to single spaces, for pattern matching. */
export function normalizeLabel(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Decides a question's category from its key, label and kind. Deliberately broad for the
 * sensitive categories: a question that merely looks like EEO, authorization or an attestation
 * is kept away from the LLM (invariant 3). `hint` marks a question the ATS itself filed under
 * its EEO section.
 */
export function categorizeQuestion(
  question: Pick<FormQuestion, "key" | "label" | "kind">,
  hint?: "eeo",
): QuestionCategory {
  if (hint === "eeo") return "eeo";
  const text = normalizeLabel(`${question.key} ${question.label}`);
  if (COVER_LETTER_PATTERNS.some((p) => p.test(text))) return "cover_letter";
  if (question.kind === "file" && RESUME_PATTERNS.some((p) => p.test(text))) return "resume";
  if (STANDARD_KEYS.has(question.key.toLowerCase()) || question.kind === "location")
    return "standard";
  if (EEO_PATTERNS.some((p) => p.test(text))) return "eeo";
  if (AUTHORIZATION_PATTERNS.some((p) => p.test(text))) return "authorization";
  if (ATTESTATION_PATTERNS.some((p) => p.test(text))) return "attestation";
  return "custom";
}

/** Categories whose answers must never be drafted by an LLM (invariant 3). */
export const NEVER_LLM_CATEGORIES: readonly QuestionCategory[] = [
  "eeo",
  "attestation",
  "authorization",
];
