/**
 * FNV-1a (64-bit) as 16 hex characters. Not cryptographic: it identifies normalised forms and
 * questions (`FormQuestions.hash`, `OpenQuestion.id`) and must work in Lambda, the CLI and the
 * browser alike, so it uses no `node:` module.
 */
export function fnv1a64(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

/** A stable hash of any JSON value: arrays keep their order, object keys are sorted. */
export function stableHash(value: unknown): string {
  return fnv1a64(canonicalJson(value));
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(",")}}`;
  }
  // undefined and functions have no JSON form; they only occur as dropped object values.
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? JSON.stringify(value)
    : "null";
}
