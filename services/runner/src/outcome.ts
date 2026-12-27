import type { SubmitOutcome } from "./adapters/types.ts";

/** What an adapter reads off the page after submit; classification is pure so it can be tested. */
export interface PageState {
  url: string;
  /** Visible text, trimmed; adapters cap it (a few thousand characters is plenty). */
  text: string;
  /** Field keys the form marked as invalid (`<key>-error` elements with text). */
  errorFields: string[];
  /** A captcha or interactive check is rendered and visible. */
  challengeVisible: boolean;
  /** An input for an emailed security or verification code is visible. */
  codeInputVisible: boolean;
  /**
   * The application form is still on the page. While it is, confirmation-like text proves
   * nothing: the posting itself (third-party text, invariant 6) may say "thank you for applying".
   */
  formVisible: boolean;
}

const CONFIRMATION_TEXT =
  /thank you for applying|thanks for applying|application (?:has been|was) (?:submitted|received)|we(?:'ve| have) received your application|your application has been received/i;

/** Order matters: a confirmation beats everything; a code request beats a challenge frame that may still be mounted. */
export function classifySubmit(state: PageState): SubmitOutcome {
  const path = safePath(state.url);
  if (path !== null && /\/confirmation\/?$/.test(path)) {
    return { kind: "confirmed", evidence: state.url };
  }
  const confirmed = state.formVisible ? null : CONFIRMATION_TEXT.exec(state.text);
  if (confirmed !== null) return { kind: "confirmed", evidence: confirmed[0] };
  if (state.errorFields.length > 0) {
    return { kind: "validation_errors", fields: [...new Set(state.errorFields)].sort() };
  }
  if (state.codeInputVisible) return { kind: "verification_code" };
  if (state.challengeVisible) return { kind: "challenge" };
  return { kind: "unknown", url: state.url };
}

function safePath(url: string): string | null {
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
}

/** The failure reason and field keys an outcome maps to when it is final (docs/runner.md#run-sequence). */
export function failureOf(outcome: Exclude<SubmitOutcome, { kind: "confirmed" }>): {
  reason: "validation_errors" | "challenge_timeout" | "verification_timeout" | "unknown_outcome";
  fieldKeys: string[];
  evidence: string;
} {
  switch (outcome.kind) {
    case "validation_errors":
      return {
        reason: "validation_errors",
        fieldKeys: outcome.fields,
        evidence: `the form rejected: ${outcome.fields.join(", ")}`,
      };
    case "challenge":
      return {
        reason: "challenge_timeout",
        fieldKeys: [],
        evidence: "a captcha or interactive check stayed unsolved",
      };
    case "verification_code":
      return {
        reason: "verification_timeout",
        fieldKeys: [],
        evidence: "the form asked for an emailed code and none was entered in time",
      };
    case "unknown":
      return {
        reason: "unknown_outcome",
        fieldKeys: [],
        evidence: `submit was clicked; the page ended at ${outcome.url}`,
      };
  }
}
