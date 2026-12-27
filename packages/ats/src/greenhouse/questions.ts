import {
  categorizeQuestion,
  type Company,
  type FormQuestion,
  type QuestionKind,
  type QuestionOption,
} from "@job-agent/core";
import { z } from "zod";
import { fetchJson, type HttpDeps } from "../http.ts";
import { greenhouseApiHost } from "./normalize.ts";

/**
 * The form definition the Job Board API returns with `?questions=true`
 * (docs/ats.md#greenhouse, verified 2026-12-15). Only the fields we use are declared.
 */
const OptionValue = z.union([z.string(), z.number(), z.boolean()]);

export const GreenhouseQuestionField = z.object({
  name: z.string(),
  type: z.string(),
  values: z
    .array(z.object({ label: z.string(), value: OptionValue }))
    .nullable()
    .optional(),
});

export const GreenhouseQuestion = z.object({
  label: z.string(),
  required: z.boolean().nullable().optional(),
  description: z.string().nullable().optional(),
  fields: z.array(GreenhouseQuestionField),
});
export type GreenhouseQuestion = z.infer<typeof GreenhouseQuestion>;

/** The newer demographic survey format: its own ids and option lists. */
export const GreenhouseDemographicQuestion = z.object({
  id: z.number().int(),
  label: z.string(),
  required: z.boolean().nullable().optional(),
  type: z.string(),
  answer_options: z.array(z.object({ id: z.number().int(), label: z.string() })).default([]),
});

export const GreenhouseJobWithQuestions = z.object({
  id: z.number().int(),
  questions: z.array(z.unknown()).nullable().default([]),
  location_questions: z.array(z.unknown()).nullable().default([]),
  compliance: z
    .array(z.object({ type: z.string(), questions: z.array(z.unknown()).nullable().default([]) }))
    .nullable()
    .default([]),
  demographic_questions: z
    .object({ questions: z.array(z.unknown()).nullable().default([]) })
    .nullable()
    .optional(),
});
export type GreenhouseJobWithQuestions = z.infer<typeof GreenhouseJobWithQuestions>;

export function greenhouseQuestionsUrl(company: Company, externalId: string): string {
  return `https://${greenhouseApiHost(company.region)}/v1/boards/${encodeURIComponent(company.token)}/jobs/${encodeURIComponent(externalId)}?questions=true`;
}

const KIND_BY_TYPE: Record<string, QuestionKind> = {
  input_text: "text",
  textarea: "textarea",
  input_file: "file",
  multi_value_single_select: "select",
  multi_value_multi_select: "multiselect",
  input_number: "number",
};

/**
 * The field a question is answered through. Resume and cover letter offer an upload and a
 * "type it instead" textarea; the upload is the one we fill. Hidden fields are never ours.
 */
function pickField(question: GreenhouseQuestion) {
  const visible = question.fields.filter((f) => f.type !== "input_hidden");
  return visible.find((f) => f.type === "input_file") ?? visible[0];
}

function emptyToNull(text: string | undefined): string | null {
  return text === undefined || text === "" ? null : text;
}

function optionsOf(values: z.infer<typeof GreenhouseQuestionField>["values"]): QuestionOption[] {
  return (values ?? []).map((v) => ({ label: v.label, value: String(v.value) }));
}

function normalizeOne(
  raw: unknown,
  context: { location?: boolean; eeo?: boolean },
): FormQuestion | null {
  const parsed = GreenhouseQuestion.safeParse(raw);
  if (!parsed.success) return null;
  const question = parsed.data;
  const field = pickField(question);
  if (field === undefined) return null;
  const kind: QuestionKind =
    context.location === true ? "location" : (KIND_BY_TYPE[field.type] ?? "text");
  const base = { key: field.name, label: question.label.trim(), kind };
  return {
    ...base,
    description: emptyToNull(question.description?.trim()),
    required: question.required === true,
    options: optionsOf(field.values),
    category: categorizeQuestion(base, context.eeo === true ? "eeo" : undefined),
    maxLength: null,
  };
}

function normalizeDemographic(raw: unknown): FormQuestion | null {
  const parsed = GreenhouseDemographicQuestion.safeParse(raw);
  if (!parsed.success) return null;
  const q = parsed.data;
  return {
    key: `demographic_question_${String(q.id)}`,
    label: q.label.trim(),
    description: null,
    required: q.required === true,
    kind: q.type === "multi_value_multi_select" ? "multiselect" : "select",
    options: q.answer_options.map((o) => ({ label: o.label, value: String(o.id) })),
    category: "eeo",
    maxLength: null,
  };
}

/**
 * Every question of the form as a `FormQuestion`, in form order: the main questions, the location
 * questions, then the voluntary EEO sections, which are always filed under `eeo` whatever their
 * labels say (invariant 3). A question of an unknown shape is skipped, never guessed.
 */
export function normalizeGreenhouseQuestions(payload: GreenhouseJobWithQuestions): FormQuestion[] {
  const out: FormQuestion[] = [];
  const seen = new Set<string>();
  const push = (q: FormQuestion | null) => {
    if (q !== null && !seen.has(q.key)) {
      seen.add(q.key);
      out.push(q);
    }
  };
  for (const raw of payload.questions ?? []) push(normalizeOne(raw, {}));
  for (const raw of payload.location_questions ?? []) push(normalizeOne(raw, { location: true }));
  for (const section of payload.compliance ?? []) {
    for (const raw of section.questions ?? []) push(normalizeOne(raw, { eeo: true }));
  }
  for (const raw of payload.demographic_questions?.questions ?? []) push(normalizeDemographic(raw));
  return out;
}

export interface GreenhouseQuestionsResult {
  questions: FormQuestion[];
  /** The payload as returned, stored as `questions.json` for later inspection. */
  raw: unknown;
}

/** Fetches and normalises one posting's form. Throws `AtsHttpError` when the board can't be read. */
export async function fetchGreenhouseQuestions(
  company: Company,
  externalId: string,
  deps: HttpDeps,
): Promise<GreenhouseQuestionsResult> {
  const raw = await fetchJson(greenhouseQuestionsUrl(company, externalId), deps);
  const payload = GreenhouseJobWithQuestions.parse(raw);
  return { questions: normalizeGreenhouseQuestions(payload), raw };
}
