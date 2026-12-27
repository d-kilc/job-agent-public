/**
 * Lowercases and folds punctuation so "Full-Stack  Engineer" and "full stack engineer" compare equal.
 * Used by every text-matching filter rule and by `normalizeTitle`.
 */
export function foldText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‐-―]/g, "-") // unicode hyphens and dashes
    .replace(/[-_/()[\],.:;|&+?!"'“”‘’…*]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface PhraseOptions {
  /** Let the phrase's last word match its plural too ("salary expectation" in "salary expectations?"). */
  allowPlural?: boolean;
}

/** True when `phrase` occurs in `text` as whole words, after folding both. */
export function containsPhrase(text: string, phrase: string, options: PhraseOptions = {}): boolean {
  const folded = foldText(phrase);
  if (folded === "") return false;
  const tail = options.allowPlural === true ? "(?:e?s)?" : "";
  const pattern = new RegExp(`(?:^|\\s)${escapeRegExp(folded)}${tail}(?=\\s|$)`);
  return pattern.test(foldText(text));
}

/** The first phrase from `phrases` found in `text`, or undefined. */
export function findPhrase(text: string, phrases: readonly string[]): string | undefined {
  return phrases.find((phrase) => containsPhrase(text, phrase));
}

/**
 * A title key for repost detection: folded, with workplace noise removed, so
 * "Senior Software Engineer (Remote)" and "Senior Software Engineer - Hybrid" compare equal.
 * Seniority words stay: a senior and a mid-level opening are different jobs.
 */
export function normalizeTitle(title: string): string {
  return foldText(title)
    .replace(/\b(remote|hybrid|onsite|on site|in office|us|usa)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
