import {
  COVER_LETTER_MAX_WORDS,
  COVER_LETTER_MIN_WORDS,
  MAX_BULLETS_PER_ROLE,
  MAX_BULLET_CHARS,
  MAX_SUMMARY_CHARS,
  MIN_BULLETS_PER_ROLE,
  coverLetterText,
  profileSources,
  punctuationProblem,
  wordCount,
  type CoverLetter,
  type FidelityDocument,
  type FidelityIssue,
  type FormQuestion,
  type Profile,
  type ProfileSource,
  type ProposedAnswer,
  type TailoredResume,
} from "@job-agent/core";
import { foldText } from "../text.ts";
import { unsupportedNumbers } from "./numbers.ts";

/**
 * The deterministic fidelity checks (docs/llm.md#verify-fidelity). They run before the LLM judge
 * and are the hard floor: unknown ids, achievements moved between roles, numbers that are not in
 * the cited sources and skills the profile doesn't have never reach review.
 */

const DEFAULT_ANSWER_MAX_CHARS = 1500;

interface Checker {
  issues: FidelityIssue[];
  add(
    check: FidelityIssue["check"],
    document: FidelityDocument,
    path: string,
    message: string,
  ): void;
}

function checker(): Checker {
  const issues: FidelityIssue[] = [];
  return {
    issues,
    add: (check, document, path, message) => {
      issues.push({ check, document, path, message });
    },
  };
}

/** The year numbers a role's dates contribute to what its bullets may mention. */
function roleYears(profile: Profile, experienceId: string): string[] {
  const role = profile.experience.find((e) => e.id === experienceId);
  if (role === undefined) return [];
  return [role.start.slice(0, 4), ...(role.end === null ? [] : [role.end.slice(0, 4)])];
}

function skillIndex(profile: Profile): { exact: Set<string>; texts: string[] } {
  const exact = new Set<string>();
  const texts: string[] = [];
  for (const group of profile.skills) for (const s of group.skills) exact.add(foldText(s));
  for (const role of profile.experience) {
    for (const b of role.bullets) {
      for (const tag of b.tags) exact.add(foldText(tag));
      texts.push(b.text.toLowerCase());
    }
  }
  for (const project of profile.projects) {
    for (const b of project.bullets) {
      for (const tag of b.tags) exact.add(foldText(tag));
      texts.push(b.text.toLowerCase());
    }
  }
  return { exact, texts };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when the profile lists the skill (or a longer name it abbreviates, "Postgres" for
 * "PostgreSQL"), tags a bullet with it, or a bullet's text mentions it as a whole word.
 */
export function profileHasSkill(profile: Profile, skill: string): boolean {
  const { exact, texts } = skillIndex(profile);
  const folded = foldText(skill);
  if (folded === "") return false;
  if ([...exact].some((e) => e === folded || (folded.length >= 4 && e.startsWith(folded)))) {
    return true;
  }
  const raw = skill.trim().toLowerCase();
  const pattern = new RegExp(`(^|[^a-z0-9+#])${escapeRegExp(raw)}(?=$|[^a-z0-9+#])`);
  return texts.some((t) => pattern.test(t));
}

function checkLine(
  c: Checker,
  document: FidelityDocument,
  path: string,
  line: { text: string; sourceIds: string[] },
  sources: Map<string, ProfileSource>,
  options: {
    allowedParents?: Set<string>;
    allowedSections?: Set<ProfileSource["section"]>;
    extraContext?: string[];
    maxChars?: number;
  },
): void {
  const texts: string[] = [...(options.extraContext ?? [])];
  for (const id of line.sourceIds) {
    const source = sources.get(id);
    if (source === undefined) {
      c.add("unknown_source", document, path, `source "${id}" is not in the profile`);
      continue;
    }
    if (options.allowedParents !== undefined && !options.allowedParents.has(source.parentId)) {
      c.add(
        "source_outside_section",
        document,
        path,
        `source "${id}" belongs to ${source.parentId}, not to this section`,
      );
      continue;
    }
    if (options.allowedSections !== undefined && !options.allowedSections.has(source.section)) {
      c.add(
        "source_outside_section",
        document,
        path,
        `source "${id}" is a ${source.section} entry and can't support this line`,
      );
      continue;
    }
    texts.push(source.text);
  }
  const missing = unsupportedNumbers(line.text, texts);
  if (missing.length > 0) {
    c.add(
      "number_not_in_source",
      document,
      path,
      `${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not in the cited sources`,
    );
  }
  if (options.maxChars !== undefined && line.text.length > options.maxChars) {
    c.add(
      "text_too_long",
      document,
      path,
      `${String(line.text.length)} characters; the limit is ${String(options.maxChars)}`,
    );
  }
}

/**
 * Phrases no candidate writes about themselves: talk of "the profile" or "the candidate",
 * notes that something is missing or will be filled in later, AI self-reference and bracketed
 * placeholders. Any of them in a submitted answer or letter would give the drafting away.
 */
const SELF_REFERENCE_PATTERNS: readonly RegExp[] = [
  /\b(my|the|this|your) profile\b/i,
  /\bthe candidate\b/i,
  /\b(my|the) (resume|cv) (doesn't|does not|lacks|has no)\b/i,
  /\b(i'll|i will) (fill|insert)\b|\bplease (fill|insert|confirm|add)\b/i,
  /\bbefore submitting\b|\bplaceholder\b/i,
  /\bas an ai(?= (?:language )?model\b|,)|\bas a (?:large )?language model\b|\bi (?:can't|cannot|am unable to) (?:answer|determine|know)\b/i,
  /\[[^\]]*\]|\{\{|<[a-z_ ]+>/i,
];

/** The first self-referencing phrase in a drafted line, or null when it reads like the candidate. */
export function selfReference(text: string): string | null {
  const normalized = text.replace(/[\u2018\u2019]/g, "'");
  for (const pattern of SELF_REFERENCE_PATTERNS) {
    const match = pattern.exec(normalized);
    if (match !== null) return match[0];
  }
  return null;
}

function checkSelfReference(
  c: Checker,
  document: FidelityDocument,
  path: string,
  text: string,
): void {
  const phrase = selfReference(text);
  if (phrase !== null) {
    c.add(
      "self_reference",
      document,
      path,
      `"${phrase}" reads as written about the candidate, not by them; write in their voice, or leave the answer empty`,
    );
  }
}

/** The owner's hard rule for letters and drafted answers (docs/llm.md#writing-style). */
function checkPunctuation(
  c: Checker,
  document: FidelityDocument,
  path: string,
  text: string,
): void {
  const problem = punctuationProblem(text);
  if (problem !== null) c.add("banned_punctuation", document, path, problem);
}

export function checkResume(resume: TailoredResume, profile: Profile): FidelityIssue[] {
  const c = checker();
  const sources = profileSources(profile);
  const doc = "resume";

  if (resume.summary !== null) {
    checkLine(c, doc, "summary", resume.summary, sources, {
      allowedSections: new Set(["summary", "fact"]),
      maxChars: MAX_SUMMARY_CHARS,
    });
  }

  const profileIds = profile.experience.map((e) => e.id);
  const resumeIds = resume.experience.map((e) => e.experienceId);
  for (const id of profileIds) {
    if (!resumeIds.includes(id))
      c.add("missing_experience", doc, "experience", `experience "${id}" was left out`);
  }
  resume.experience.forEach((entry, i) => {
    const path = `experience[${String(i)}]`;
    if (!profileIds.includes(entry.experienceId)) {
      c.add(
        "unknown_experience",
        doc,
        path,
        `experience "${entry.experienceId}" is not in the profile`,
      );
      return;
    }
    const role = profile.experience.find((e) => e.id === entry.experienceId);
    const available = role?.bullets.length ?? 0;
    const min = Math.min(MIN_BULLETS_PER_ROLE, available);
    if (entry.bullets.length < min || entry.bullets.length > MAX_BULLETS_PER_ROLE) {
      c.add(
        "bullet_count",
        doc,
        path,
        `experience "${entry.experienceId}" has ${String(entry.bullets.length)} bullets; expected ${String(min)}–${String(MAX_BULLETS_PER_ROLE)} (every role, older ones included)`,
      );
    }
    entry.bullets.forEach((bullet, j) => {
      checkLine(c, doc, `${path}.bullets[${String(j)}]`, bullet, sources, {
        allowedParents: new Set([entry.experienceId]),
        extraContext: roleYears(profile, entry.experienceId),
        maxChars: MAX_BULLET_CHARS,
      });
    });
  });
  const kept = resumeIds.filter((id) => profileIds.includes(id));
  const expectedOrder = profileIds.filter((id) => kept.includes(id));
  if (kept.join() !== expectedOrder.join()) {
    c.add("experience_order", doc, "experience", "experiences must keep the profile's order");
  }

  const projectIds = new Set(profile.projects.map((p) => p.id));
  resume.projects.forEach((entry, i) => {
    const path = `projects[${String(i)}]`;
    if (!projectIds.has(entry.projectId)) {
      c.add("unknown_project", doc, path, `project "${entry.projectId}" is not in the profile`);
      return;
    }
    entry.bullets.forEach((bullet, j) => {
      checkLine(c, doc, `${path}.bullets[${String(j)}]`, bullet, sources, {
        allowedParents: new Set([entry.projectId]),
        maxChars: MAX_BULLET_CHARS,
      });
    });
  });

  const educationIds = new Set(profile.education.map((e) => e.id));
  resume.educationIds.forEach((id, i) => {
    if (!educationIds.has(id))
      c.add(
        "unknown_education",
        doc,
        `educationIds[${String(i)}]`,
        `education "${id}" is not in the profile`,
      );
  });

  resume.skills.forEach((group, i) => {
    group.skills.forEach((skill, j) => {
      if (!profileHasSkill(profile, skill)) {
        c.add(
          "unknown_skill",
          doc,
          `skills[${String(i)}].skills[${String(j)}]`,
          `"${skill}" is not in the profile`,
        );
      }
    });
  });

  return c.issues;
}

/** Numbers in a cover letter may come from the cited sources or from the posting itself. */
export function checkCoverLetter(
  letter: CoverLetter,
  profile: Profile,
  context: { postingText: string },
): FidelityIssue[] {
  const c = checker();
  const sources = profileSources(profile);
  letter.paragraphs.forEach((paragraph, i) => {
    checkLine(c, "cover_letter", `paragraphs[${String(i)}]`, paragraph, sources, {
      extraContext: [context.postingText],
    });
    checkSelfReference(c, "cover_letter", `paragraphs[${String(i)}]`, paragraph.text);
    checkPunctuation(c, "cover_letter", `paragraphs[${String(i)}]`, paragraph.text);
  });
  const words = wordCount(coverLetterText(letter));
  if (words < COVER_LETTER_MIN_WORDS || words > COVER_LETTER_MAX_WORDS) {
    c.add(
      "word_count",
      "cover_letter",
      "paragraphs",
      `${String(words)} words; expected ${String(COVER_LETTER_MIN_WORDS)}–${String(COVER_LETTER_MAX_WORDS)}`,
    );
  }
  return c.issues;
}

/** LLM-drafted answers are checked like cover-letter paragraphs, within each field's length limit. */
export function checkAnswers(
  answers: readonly ProposedAnswer[],
  questions: readonly FormQuestion[],
  profile: Profile,
  context: { postingText: string },
): FidelityIssue[] {
  const c = checker();
  const sources = profileSources(profile);
  const byKey = new Map(questions.map((q) => [q.key, q]));
  for (const answer of answers) {
    if (answer.source !== "llm" || typeof answer.value !== "string") continue;
    const question = byKey.get(answer.key);
    checkLine(
      c,
      "answers",
      `answers.${answer.key}`,
      { text: answer.value, sourceIds: answer.sourceIds },
      sources,
      {
        extraContext: [context.postingText],
        maxChars: question?.maxLength ?? DEFAULT_ANSWER_MAX_CHARS,
      },
    );
    checkSelfReference(c, "answers", `answers.${answer.key}`, answer.value);
    checkPunctuation(c, "answers", `answers.${answer.key}`, answer.value);
  }
  return c.issues;
}

export function checkPageLimit(pages: number, limit: number): FidelityIssue[] {
  if (pages <= limit) return [];
  return [
    {
      check: "page_limit",
      document: "resume",
      path: "pdf",
      message: `${String(pages)} pages; the limit is ${String(limit)}`,
    },
  ];
}
