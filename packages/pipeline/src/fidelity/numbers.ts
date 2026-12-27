/**
 * Numbers as the fidelity checks compare them (docs/llm.md#verify-fidelity): every number,
 * percentage, money amount and multiplier in generated text must appear in its cited sources.
 * Both sides go through the same normalisation, so "40%" matches "40 percent" and "$1.2M"
 * matches "1.2 million".
 */

const WORD_NUMBERS: Record<string, string> = {
  zero: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
  eleven: "11",
  twelve: "12",
  fifteen: "15",
  twenty: "20",
  thirty: "30",
  forty: "40",
  fifty: "50",
  hundred: "100",
  dozen: "12",
};

const SUFFIX: Record<string, string> = {
  "%": "%",
  percent: "%",
  pct: "%",
  k: "k",
  thousand: "k",
  m: "m",
  mm: "m",
  million: "m",
  b: "b",
  bn: "b",
  billion: "b",
  x: "x",
};

/**
 * A number with an optional currency sign and scale suffix. Digits glued to letters on the left
 * ("p99", "ES2024") or right ("900ms", "base64") still count: the digits are what must match.
 * Identifiers like "base64" are rare in resume lines and appear in the source too when they do.
 */
const NUMBER_PATTERN =
  /[$€£]?\s?(?<!\d)(\d+(?:,\d{3})*(?:\.\d+)?)(?!\d)(?:\s?(%|percent|pct|thousand|million|billion|mm|bn|k|m|b|x)(?![\p{L}]))?/giu;

/** Lower-cases and turns number words into digits so the pattern finds them. */
function prepare(text: string): string {
  return text
    .toLowerCase()
    .replace(/~|≈|approx\.?|approximately|about /g, " ")
    .replace(/\b([a-z]+)\b/g, (word) => WORD_NUMBERS[word] ?? word);
}

/** Normalised number tokens in `text`, e.g. "40%", "1.2m", "900", "1200". Order kept, duplicates kept. */
export function extractNumbers(text: string): string[] {
  const out: string[] = [];
  for (const match of prepare(text).matchAll(NUMBER_PATTERN)) {
    const digits = (match[1] ?? "").replace(/,/g, "");
    const suffix = match[2] === undefined ? "" : (SUFFIX[match[2]] ?? "");
    out.push(`${digits}${suffix}`);
  }
  return out;
}

/** The numbers in `text` that none of the `sources` contain. */
export function unsupportedNumbers(text: string, sources: readonly string[]): string[] {
  const allowed = new Set(sources.flatMap((s) => extractNumbers(s)));
  return [...new Set(extractNumbers(text))].filter((n) => !allowed.has(n));
}
