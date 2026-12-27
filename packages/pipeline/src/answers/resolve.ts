import {
  normalizeLabel,
  openQuestionId,
  type Answer,
  type AnswerBank,
  type AnswerValue,
  type FormQuestion,
  type Profile,
  type ProposedAnswer,
} from "@job-agent/core";
import { containsPhrase, foldText } from "../text.ts";

/**
 * The answer resolution order (docs/llm.md#answer-questions). Pure: given the form, the profile
 * and the bank it decides every answer's source. The LLM never sees `eeo`, `attestation` or
 * `authorization` questions (invariant 3): they are answered from the bank or become open
 * questions for you.
 */

export interface ResolveAnswersInput {
  questions: readonly FormQuestion[];
  profile: Profile;
  bank: AnswerBank;
  /** The cover letter text when one was written; null when the form has no cover letter field. */
  coverLetterText: string | null;
}

export interface ResolvedAnswers {
  /** One per question, in form order. LLM candidates carry `source: "llm"` and a null value. */
  answers: ProposedAnswer[];
  /** Questions with no safe source: each becomes (or joins) an `OpenQuestion`. */
  open: FormQuestion[];
  /** Free-text questions the answer-questions step may draft. */
  llm: FormQuestion[];
}

type Resolution =
  | { kind: "answer"; answer: ProposedAnswer }
  | { kind: "open" }
  | { kind: "blank" }
  | { kind: "llm" };

const answerOf = (
  question: FormQuestion,
  value: AnswerValue,
  source: ProposedAnswer["source"],
  ref: string | null = null,
): ProposedAnswer => ({ key: question.key, value, source, sourceIds: [], ref });

// ---- Standard fields ---------------------------------------------------------------------------

function linkFor(profile: Profile, pattern: RegExp): string | null {
  const link = profile.basics.links.find((l) => pattern.test(l.label) || pattern.test(l.url));
  return link?.url ?? null;
}

function otherLink(profile: Profile): string | null {
  const link = profile.basics.links.find((l) => !/linkedin|github/i.test(`${l.label} ${l.url}`));
  return link?.url ?? null;
}

/** What `profile.basics` (and the current role) can answer, by field key or by label. */
export function profileValueFor(question: FormQuestion, profile: Profile): string | null {
  const { basics } = profile;
  const key = question.key.toLowerCase();
  const label = normalizeLabel(question.label);
  const [first = "", ...rest] = basics.name.trim().split(/\s+/);
  const matches = (keys: string[], labelPattern: RegExp) =>
    keys.includes(key) || (!key.startsWith("question_") ? false : labelPattern.test(label));
  if (
    question.kind === "location" ||
    matches(["location", "candidate_location"], /^(current )?(location|city)$/)
  )
    return basics.location;
  if (
    matches(
      ["first_name", "preferred_first_name", "preferred_name"],
      /^(legal |preferred )?(first|given) name( preferred)?$|^preferred name$/,
    )
  )
    return first;
  if (matches(["last_name"], /^(legal )?(last|family) name$|^surname$/)) return rest.join(" ");
  if (matches(["name", "full_name", "legal_name"], /^((full|legal|full legal) )?name$/))
    return basics.name;
  if (matches(["email"], /^e ?mail( address)?$/)) return basics.email;
  if (matches(["phone"], /^(phone|phone number|mobile)$/)) return basics.phone ?? null;
  if (matches(["current_company", "company"], /^current (company|employer)$/))
    return profile.experience.find((e) => e.end === null)?.company ?? null;
  if (matches(["linkedin_profile", "linkedin"], /linkedin/)) return linkFor(profile, /linkedin/i);
  if (matches(["github"], /github/)) return linkFor(profile, /github/i);
  if (
    matches(["website", "portfolio"], /^(personal )?(website|portfolio|portfolio url|website url)$/)
  )
    return otherLink(profile);
  return null;
}

// ---- EEO -----------------------------------------------------------------------------------------

const DECLINE_PATTERN =
  /decline|prefer not|don t wish|do not wish|choose not|rather not|not to (answer|say|disclose)/;

function eeoField(label: string): keyof AnswerBank["eeo"] | null {
  const text = normalizeLabel(label);
  if (/gender|\bsex\b/.test(text)) return "gender";
  if (/race|ethnic|hispanic|latino/.test(text)) return "race";
  if (text.includes("veteran")) return "veteran";
  if (text.includes("disabilit")) return "disability";
  return null;
}

function findOption(question: FormQuestion, wanted: string): string | null {
  const target = foldText(wanted);
  const exact = question.options.find(
    (o) => foldText(o.label) === target || foldText(o.value) === target,
  );
  if (exact) return exact.value;
  return null;
}

function resolveEeo(question: FormQuestion, bank: AnswerBank): Resolution {
  const field = eeoField(question.label);
  const wanted = field === null ? "decline" : bank.eeo[field];
  if (question.options.length === 0)
    return question.required ? { kind: "open" } : { kind: "blank" };
  const value =
    wanted === "decline"
      ? (question.options.find((o) => DECLINE_PATTERN.test(normalizeLabel(o.label)))?.value ?? null)
      : findOption(question, wanted);
  if (value === null) return question.required ? { kind: "open" } : { kind: "blank" };
  return { kind: "answer", answer: answerOf(question, value, "eeo") };
}

// ---- Answer bank -------------------------------------------------------------------------------

/** Bank entries whose match phrases occur in the label, as whole words (plural tolerated) after folding. */
export function bankMatches(question: FormQuestion, bank: AnswerBank): Answer[] {
  return bank.answers.filter((a) =>
    a.match.some((phrase) => containsPhrase(question.label, phrase, { allowPlural: true })),
  );
}

/** A bank answer as a value for the question's kind, or null when it can't be applied exactly. */
export function applyBankAnswer(question: FormQuestion, answer: Answer): AnswerValue | null {
  const text = answer.answer.trim();
  switch (question.kind) {
    case "text":
    case "textarea":
    case "location":
      return text;
    case "number":
      return /^-?\d+(\.\d+)?$/.test(text) ? text : null;
    case "checkbox":
      if (/^(yes|true|y|1)$/i.test(text)) return "true";
      if (/^(no|false|n|0)$/i.test(text)) return "false";
      return null;
    case "select":
      return findOption(question, text);
    case "multiselect": {
      const parts = text
        .split(/[;,]/)
        .map((p) => p.trim())
        .filter((p) => p !== "");
      const values = parts.map((p) => findOption(question, p));
      return parts.length > 0 && values.every((v): v is string => v !== null) ? values : null;
    }
    case "file":
      return null;
  }
}

function resolveFromBank(question: FormQuestion, bank: AnswerBank): Resolution | null {
  const matches = bankMatches(question, bank);
  const distinct = new Set(matches.map((m) => foldText(m.answer)));
  if (distinct.size > 1) return { kind: "open" };
  const match = matches[0];
  if (match === undefined) return null;
  const value = applyBankAnswer(question, match);
  if (value === null) return { kind: "open" };
  return { kind: "answer", answer: answerOf(question, value, "bank", match.id) };
}

// ---- The order ---------------------------------------------------------------------------------

const LINK_PATTERN = /linkedin|github|portfolio|website|\burl\b|\blink\b|profile/;

function asksForLink(question: FormQuestion): boolean {
  return LINK_PATTERN.test(normalizeLabel(question.label));
}

function resolveOne(question: FormQuestion, input: ResolveAnswersInput): Resolution {
  const fallback = (): Resolution => (question.required ? { kind: "open" } : { kind: "blank" });
  switch (question.category) {
    case "resume":
      return { kind: "answer", answer: answerOf(question, "resume", "document") };
    case "cover_letter": {
      if (input.coverLetterText === null) return fallback();
      const value = question.kind === "file" ? "cover_letter" : input.coverLetterText;
      return { kind: "answer", answer: answerOf(question, value, "document") };
    }
    case "standard": {
      const value = profileValueFor(question, input.profile);
      return value === null
        ? fallback()
        : { kind: "answer", answer: answerOf(question, value, "profile") };
    }
    case "eeo":
      return resolveEeo(question, input.bank);
    case "authorization":
    case "attestation":
      return resolveFromBank(question, input.bank) ?? fallback();
    case "custom": {
      const fromProfile = profileValueFor(question, input.profile);
      if (fromProfile !== null)
        return { kind: "answer", answer: answerOf(question, fromProfile, "profile") };
      const fromBank = resolveFromBank(question, input.bank);
      if (fromBank !== null) return fromBank;
      // A link or an identifier is a fact the model can't know; free text it may draft.
      if (asksForLink(question)) return fallback();
      if (question.kind === "text" || question.kind === "textarea") return { kind: "llm" };
      return fallback();
    }
  }
}

export function resolveAnswers(input: ResolveAnswersInput): ResolvedAnswers {
  const answers: ProposedAnswer[] = [];
  const open: FormQuestion[] = [];
  const llm: FormQuestion[] = [];
  for (const question of input.questions) {
    const resolution = resolveOne(question, input);
    switch (resolution.kind) {
      case "answer":
        answers.push(resolution.answer);
        break;
      case "open":
        open.push(question);
        answers.push(answerOf(question, null, "open", openQuestionId(question)));
        break;
      case "blank":
        answers.push(answerOf(question, null, "blank"));
        break;
      case "llm":
        llm.push(question);
        answers.push(answerOf(question, null, "llm"));
        break;
    }
  }
  return { answers, open, llm };
}

/**
 * Checks an edited answer the way the resolver would have: choice values must be real options,
 * numbers numeric, files untouched. Returns the problem, or null when the value is acceptable.
 */
export function validateAnswerValue(question: FormQuestion, value: AnswerValue): string | null {
  if (value === null) return question.required ? "a required question can't be blank" : null;
  switch (question.kind) {
    case "file":
      return "file answers come from the rendered documents";
    case "select":
      return typeof value === "string" && question.options.some((o) => o.value === value)
        ? null
        : "must be one of the question's options";
    case "multiselect":
      return Array.isArray(value) && value.every((v) => question.options.some((o) => o.value === v))
        ? null
        : "every value must be one of the question's options";
    case "checkbox":
      return value === "true" || value === "false" ? null : "must be true or false";
    case "number":
      return typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value) ? null : "must be a number";
    case "text":
    case "textarea":
    case "location":
      if (typeof value !== "string") return "must be text";
      if (question.maxLength !== null && value.length > question.maxLength)
        return `must be at most ${String(question.maxLength)} characters`;
      return null;
  }
}
