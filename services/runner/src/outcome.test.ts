import { describe, expect, it } from "vitest";
import { classifySubmit, failureOf, type PageState } from "./outcome.ts";

const state = (overrides: Partial<PageState> = {}): PageState => ({
  url: "https://job-boards.greenhouse.io/acme/jobs/1",
  text: "Apply for this job First Name Last Name Submit application",
  errorFields: [],
  challengeVisible: false,
  codeInputVisible: false,
  formVisible: false,
  ...overrides,
});

describe("classifySubmit", () => {
  it("never confirms by text while the form is still there (posting text is third-party data)", () => {
    const blocked = state({
      formVisible: true,
      text: "About us: thank you for applying, we have received your application quickly. First Name",
    });
    expect(classifySubmit(blocked).kind).toBe("unknown");
    expect(classifySubmit({ ...blocked, errorFields: ["email"] })).toEqual({
      kind: "validation_errors",
      fields: ["email"],
    });
  });

  it("confirms by URL first, then by text", () => {
    expect(
      classifySubmit(state({ url: "https://job-boards.greenhouse.io/acme/jobs/1/confirmation" })),
    ).toEqual({
      kind: "confirmed",
      evidence: "https://job-boards.greenhouse.io/acme/jobs/1/confirmation",
    });
    expect(classifySubmit(state({ text: "Thank you for applying to Acme!" }))).toEqual({
      kind: "confirmed",
      evidence: "Thank you for applying",
    });
    // A confirmation wins even if a challenge frame is still mounted.
    expect(
      classifySubmit(
        state({ url: "https://x.example/acme/jobs/1/confirmation", challengeVisible: true }),
      ).kind,
    ).toBe("confirmed");
  });

  it("reports validation errors with sorted, unique field keys", () => {
    expect(
      classifySubmit(state({ errorFields: ["phone", "email", "phone"], challengeVisible: true })),
    ).toEqual({ kind: "validation_errors", fields: ["email", "phone"] });
  });

  it("asks for a code before a challenge, and falls back to unknown", () => {
    expect(classifySubmit(state({ codeInputVisible: true, challengeVisible: true }))).toEqual({
      kind: "verification_code",
    });
    expect(classifySubmit(state({ challengeVisible: true }))).toEqual({ kind: "challenge" });
    expect(classifySubmit(state())).toEqual({
      kind: "unknown",
      url: "https://job-boards.greenhouse.io/acme/jobs/1",
    });
    expect(classifySubmit(state({ url: "not a url" })).kind).toBe("unknown");
  });
});

describe("failureOf", () => {
  it("maps each final outcome to a reason, keys and value-free evidence", () => {
    expect(failureOf({ kind: "validation_errors", fields: ["email"] })).toEqual({
      reason: "validation_errors",
      fieldKeys: ["email"],
      evidence: "the form rejected: email",
    });
    expect(failureOf({ kind: "challenge" }).reason).toBe("challenge_timeout");
    expect(failureOf({ kind: "verification_code" }).reason).toBe("verification_timeout");
    expect(failureOf({ kind: "unknown", url: "https://x.example/after" })).toMatchObject({
      reason: "unknown_outcome",
      evidence: "submit was clicked; the page ended at https://x.example/after",
    });
  });
});
