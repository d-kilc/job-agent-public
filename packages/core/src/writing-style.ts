/**
 * Punctuation the owner never wants in text written for them, because it makes a letter or answer
 * read as machine-written (docs/llm.md#writing-style). A spaced hyphen, a double hyphen and an en
 * dash are the usual stand-ins for an em dash, so they count too. Hyphenated words ("full-stack"),
 * list bullets and number ranges ("60–70%") are fine.
 */
const BANNED_PUNCTUATION: readonly { name: string; pattern: RegExp }[] = [
  { name: "a colon", pattern: /[:：]/ },
  { name: "an em dash", pattern: /[—―⸺⸻﹘]|--/ },
  {
    name: "a dash used as punctuation",
    pattern: /(?<!\d)–|–(?!\d)|\S[ \t]+-[ \t]+\S/,
  },
];

/** What a drafted text uses that it mustn't, by name; empty when it's clean. */
export function bannedPunctuation(text: string): string[] {
  return BANNED_PUNCTUATION.filter(({ pattern }) => pattern.test(text)).map(({ name }) => name);
}

/** The problem as one line, for the model's retry and the review page; null when it's clean. */
export function punctuationProblem(text: string): string | null {
  const found = bannedPunctuation(text);
  if (found.length === 0) return null;
  return `uses ${found.join(" and ")}; rewrite the sentence with a period, a comma or a joining word`;
}
