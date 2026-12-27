import type { EmailKind, InboundEmail } from "@job-agent/core";

/**
 * The deterministic email rules (docs/email.md#processing-option-a). Precedence: a code request,
 * then a rejection (rejections often open with "thank you for applying"), then an interview
 * request, then a confirmation. Anything no rule claims goes to the LLM fallback or stays `other`.
 * Emails are third-party text: these rules only read them, and a code is only ever taken from the
 * pattern below, never from a model.
 */

export interface RuleMatch {
  kind: Exclude<EmailKind, "other">;
  /** `<kind>:<rule id>`, stored on the event for tuning. */
  rule: string;
  /** The verification code, for `verification_code` (null when the email names none). */
  code: string | null;
}

/** Lowercase, straight quotes, single spaces: what the phrase rules compare against. */
export function normalizeEmailText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

interface PhraseRule {
  id: string;
  pattern: RegExp;
}

const CODE_KEYWORD =
  /\b(?:security|verification|one[- ]time|confirmation|access|authentication)\s+code\b|\byour code\b|\bpasscode\b/i;

/** Words that sit near "code" but are never the code itself. */
const NOT_A_CODE = new Set([
  "field",
  "below",
  "application",
  "expires",
  "minutes",
  "please",
  "enter",
  "paste",
  "security",
  "verification",
]);

/** A code-shaped token: 4–12 letters and digits with a digit in it, or 6–12 capitals. */
function looksLikeCode(token: string): boolean {
  if (!/^[A-Za-z0-9]{4,12}$/.test(token)) return false;
  if (NOT_A_CODE.has(token.toLowerCase())) return false;
  if (/\d/.test(token)) return true;
  if (/^[A-Z]{6,12}$/.test(token)) return true;
  // Greenhouse's codes are 8 mixed-case characters ("aBcDeFgH").
  return token.length === 8 && /[a-z]/.test(token) && /[A-Z]/.test(token);
}

/**
 * The code in an email that asks for one: the first code-shaped token within 200 characters after
 * a "security code" style keyword, in the subject or the text. Null when there is none.
 */
export function extractCode(subject: string, text: string): string | null {
  for (const source of [text, subject]) {
    const keyword = CODE_KEYWORD.exec(source);
    if (keyword === null) continue;
    const window = source.slice(keyword.index + keyword[0].length, keyword.index + 240);
    for (const token of window.split(/[^A-Za-z0-9]+/)) {
      if (looksLikeCode(token)) return token;
    }
  }
  return null;
}

const REJECTION: PhraseRule[] = [
  {
    id: "other-candidates",
    pattern:
      /\b(?:move|moving|proceed|proceeding|go|going) forward with (?:other|another) (?:candidates?|applicants?)\b/,
  },
  {
    id: "not-move-forward",
    pattern:
      /\b(?:decided|chosen|decision) not to (?:move|proceed|go) forward\b|\b(?:will not|won't|wont|not be|are not|aren't) (?:be )?(?:moving|going|proceeding) forward with your (?:application|candidacy)\b/,
  },
  {
    id: "pursue-other",
    pattern: /\bpursue (?:other|another) (?:candidates?|applicants?)\b/,
  },
  {
    id: "not-proceed",
    pattern: /\bnot (?:to )?proceed(?:ing)? with your (?:application|candidacy)\b/,
  },
  {
    id: "position-filled",
    pattern: /\b(?:position|role|opening) has (?:already )?been filled\b/,
  },
  { id: "regret", pattern: /\bregret to (?:inform|let you know)\b/ },
  {
    id: "more-closely",
    pattern: /\b(?:candidates?|applicants?) (?:whose|who) .{0,80}more closely (?:match|align)/,
  },
  { id: "not-selected", pattern: /\b(?:you )?(?:were|have) not been selected\b/ },
  {
    id: "unable-to-offer",
    // Not "unable to offer you sponsorship": only a position.
    pattern:
      /\bunable to offer you (?:a|an|the) (?:position|role|job|opportunity|offer)\b|\bunable to move forward with your\b/,
  },
];

const INTERVIEW: PhraseRule[] = [
  {
    id: "schedule",
    pattern:
      /\b(?:schedule|set up|arrange|book) (?:a|an|some|the) (?:time|call|interview|chat|conversation|phone screen|video call|meeting)\b/,
  },
  {
    id: "invite",
    pattern:
      /\b(?:invite|inviting) you to (?:an? |the )?(?:interview|call|chat|conversation|onsite)/,
  },
  {
    id: "availability",
    pattern:
      /\b(?:share|send|let (?:me|us) know|provide) (?:me |us )?your availability\b|\bwhat times? (?:work|works) (?:best )?for you\b/,
  },
  {
    id: "next-round",
    pattern:
      /\b(?:move|moving|advance|advancing) (?:you )?(?:forward )?to the next (?:round|stage|step)\b/,
  },
  { id: "scheduling-link", pattern: /\bcalendly\.com\/|\bgoodtime\.io\/|\bcal\.com\// },
];

const CONFIRMATION: PhraseRule[] = [
  {
    id: "thank-you-for-applying",
    pattern: /\bthanks? (?:you )?for (?:applying|your application)\b/,
  },
  {
    id: "received",
    pattern:
      /\b(?:we(?:'ve| have)? received|we got) your application\b|\byour application (?:has been|was|is) (?:received|submitted)\b|\bapplication (?:received|confirmation)\b/,
  },
];

/**
 * Words that make a phrase hypothetical: "if selected, we will invite you to interview", "a
 * recruiter will reach out to schedule a call". Confirmation boilerplate is full of them, and a
 * hypothetical interview or rejection must not change a status.
 */
const CONDITIONAL =
  /\b(?:if|should|once|whether|in case|may|might|will (?:reach out|be in touch|contact you|get back to you)|would like to let you know (?:that )?if)\b/;
const CONDITIONAL_WINDOW = 60;

/** True when some match of `pattern` in `text` is not preceded closely by a conditional. */
function firesUnconditionally(pattern: RegExp, text: string): boolean {
  const global = new RegExp(
    pattern.source,
    pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`,
  );
  for (const match of text.matchAll(global)) {
    const before = text.slice(Math.max(0, match.index - CONDITIONAL_WINDOW), match.index);
    // Only the current sentence counts.
    const sentence = before.split(/[.!?\n]/).pop() ?? "";
    if (!CONDITIONAL.test(sentence)) return true;
  }
  return false;
}

function firstRule(
  rules: PhraseRule[],
  text: string,
  options: { unconditional?: boolean } = {},
): PhraseRule | undefined {
  return rules.find((rule) =>
    options.unconditional === true
      ? firesUnconditionally(rule.pattern, text)
      : rule.pattern.test(text),
  );
}

/** A keyword other than "confirmation code" asks for a code to type in. */
const LOGIN_CODE_KEYWORD =
  /\b(?:security|verification|one[- ]time|access|authentication)\s+code\b|\bpasscode\b/i;

/** The kind a rule assigns to `email`, or null when no rule fires (the LLM fallback's turn). */
export function classifyByRules(email: Pick<InboundEmail, "subject" | "text">): RuleMatch | null {
  const subject = normalizeEmailText(email.subject);
  const text = normalizeEmailText(email.text);
  const all = `${subject}\n${text}`;

  if (CODE_KEYWORD.test(email.subject) || CODE_KEYWORD.test(email.text)) {
    const code = extractCode(email.subject, email.text);
    // A "confirmation code" (or "your code") in a thank-you note is a reference number, not a
    // code to type in: only a security, verification or one-time code wins over a confirmation.
    const loginCode = LOGIN_CODE_KEYWORD.test(email.subject) || LOGIN_CODE_KEYWORD.test(email.text);
    if (loginCode || !firstRule(CONFIRMATION, all)) {
      return { kind: "verification_code", rule: "verification_code:keyword", code };
    }
  }
  for (const [kind, rules] of [
    ["rejection", REJECTION],
    ["interview_request", INTERVIEW],
    ["confirmation", CONFIRMATION],
  ] as const) {
    // Rejections and interview requests must be stated, not hypothetical.
    const rule = firstRule(rules, all, { unconditional: kind !== "confirmation" });
    if (rule !== undefined) return { kind, rule: `${kind}:${rule.id}`, code: null };
  }
  return null;
}

// ---- Hints: which company and role the email is about ----------------------------------------

/** Sender display names that say nothing about the company. */
const GENERIC_SENDERS =
  /^(?:no[- ]?reply|noreply|do not reply|greenhouse|lever|ashby|notifications?|careers?|jobs|recruiting|talent(?: acquisition)?|hiring(?: team)?|the hiring team)$/i;

const SENDER_SUFFIX =
  /\s*(?:[-–|]\s*)?(?:recruiting(?: team)?|hiring team|talent(?: acquisition| team)?|careers|jobs|people(?: team)?|hr|via greenhouse|via lever|via ashby)$/i;

function clean(hint: string | undefined): string | null {
  if (hint === undefined) return null;
  const trimmed = hint
    .replace(/^["'\s]+|["'\s.!,:;]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return trimmed.length >= 2 && trimmed.length <= 80 ? trimmed : null;
}

const SUBJECT_COMPANY: RegExp[] = [
  /\b(?:applying|application|applied|interest|candidacy)\s+(?:to|at|with)\s+(.+?)(?:\s+for\s+|\s+[-–|]\s+|[!.,:]|$)/i,
  /\b(?:interview|call|chat|conversation)\s+(?:with|at)\s+(.+?)(?:\s+for\s+|\s+[-–|]\s+|[!.,:]|$)/i,
  /^(.+?)\s+[-–|:]\s+(?:application|thank|your application|security code|interview)/i,
];

/** Titles start with a capital ("for the Senior Software Engineer role"), so "for applying" never counts. */
const TITLE: RegExp[] = [
  /\b(?:[Ff]or|[Aa]s|[Tt]o) (?:the |our |a |an )?([A-Z][\w&+/.-]*(?: [\w&+/().-]+){0,8}?) (?:position|role|opening|job)\b/g,
  /\b[Aa]pplication for (?:the |our )?([A-Z][^.!,\n]{1,80}?)(?:\s+(?:at|with)\s+|\s+[-–|]\s+|[!.,\n]|$)/g,
];

const NOT_A_TITLE = /\b(?:applying|application|interest|your|you)\b/i;

export interface EmailHints {
  companyHint: string | null;
  titleHint: string | null;
}

/** The company and job title the email names, read from its subject, sender name and first lines. */
export function extractHints(
  email: Pick<InboundEmail, "subject" | "text" | "fromName">,
): EmailHints {
  let companyHint: string | null = null;
  for (const pattern of SUBJECT_COMPANY) {
    companyHint = clean(pattern.exec(email.subject)?.[1]);
    if (companyHint !== null) break;
  }
  if (companyHint === null && email.fromName !== null) {
    const name = email.fromName.replace(SENDER_SUFFIX, "").trim();
    if (!GENERIC_SENDERS.test(name)) companyHint = clean(name);
  }
  const head = `${email.subject}\n${email.text.slice(0, 1500)}`;
  const titles = TITLE.flatMap((pattern) =>
    [...head.matchAll(pattern)].flatMap((m) => {
      const title = clean(m[1]);
      return title !== null && !NOT_A_TITLE.test(title) ? [title] : [];
    }),
  );
  const titleHint =
    titles.sort((a, b) => a.split(" ").length - b.split(" ").length || a.length - b.length)[0] ??
    null;
  return { companyHint, titleHint };
}
