import { describe, expect, it } from "vitest";
import { EMAIL_FIXTURES } from "../__fixtures__/emails.ts";
import { classifyByRules, extractCode, extractHints } from "./classify.ts";

describe("classifyByRules (sanitised fixtures)", () => {
  it.each(EMAIL_FIXTURES.map((f) => [f.name, f] as const))("%s", (_name, fixture) => {
    const result = classifyByRules(fixture.email);
    expect(result?.kind ?? null).toBe(fixture.kind);
    if (fixture.code !== undefined) expect(result?.code).toBe(fixture.code);
    const hints = extractHints(fixture.email);
    if (fixture.companyHint !== undefined) expect(hints.companyHint).toBe(fixture.companyHint);
    if (fixture.titleHint !== undefined) expect(hints.titleHint).toBe(fixture.titleHint);
  });
});

describe("rule precedence", () => {
  it("a rejection that opens with thanks is a rejection, not a confirmation", () => {
    expect(
      classifyByRules({
        subject: "Thank you for applying",
        text: "Thank you for applying. We will not be moving forward with your application.",
      })?.kind,
    ).toBe("rejection");
  });

  it("a code request wins over everything else", () => {
    expect(
      classifyByRules({
        subject: "Thank you for applying to Acme",
        text: "To finish, enter this security code: 9F3K2LQ8",
      }),
    ).toEqual({ kind: "verification_code", rule: "verification_code:keyword", code: "9F3K2LQ8" });
  });

  it("a code request without a code is still a code request, with nothing to relay", () => {
    expect(
      classifyByRules({ subject: "Your security code", text: "Use the link to sign in." }),
    ).toMatchObject({ kind: "verification_code", code: null });
  });
});

describe("extractCode", () => {
  it("skips words between the keyword and the code", () => {
    expect(extractCode("", "Your security code for the application is below:\n\n  AB12CD")).toBe(
      "AB12CD",
    );
  });

  it("never takes an ordinary word or a far-away number", () => {
    expect(extractCode("", "Enter the security code field please")).toBeNull();
    expect(extractCode("", `security code ${"x ".repeat(150)} 123456`)).toBeNull();
  });

  it("reads the subject when the text has none", () => {
    expect(extractCode("Your verification code: 551204", "")).toBe("551204");
  });
});

describe("extractHints", () => {
  it("strips team suffixes from the sender's name and ignores generic senders", () => {
    expect(
      extractHints({ subject: "Hello", text: "", fromName: "Initech Recruiting Team" }).companyHint,
    ).toBe("Initech");
    expect(
      extractHints({ subject: "Hello", text: "", fromName: "no-reply" }).companyHint,
    ).toBeNull();
  });
});
