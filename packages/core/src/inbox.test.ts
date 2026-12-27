import { describe, expect, it } from "vitest";
import { InboxAction, VerificationCode, atsForSender, inboxPlacement } from "./inbox.ts";

describe("atsForSender", () => {
  it("recognises each ATS's notification domains, subdomains included", () => {
    expect(atsForSender("no-reply@us.greenhouse-mail.io")).toBe("greenhouse");
    expect(atsForSender("NO-REPLY@GREENHOUSE.IO")).toBe("greenhouse");
    expect(atsForSender("no-reply@hire.lever.co")).toBe("lever");
    expect(atsForSender("noreply@ashbyhq.com")).toBe("ashby");
  });

  it("does not match look-alike domains", () => {
    expect(atsForSender("x@notgreenhouse.io")).toBeNull();
    expect(atsForSender("x@greenhouse.io.example.com")).toBeNull();
    expect(atsForSender("jobs@example.com")).toBeNull();
  });
});

describe("inboxPlacement", () => {
  it("is matched with a job, unmatched without, dismissed when dismissed", () => {
    expect(inboxPlacement({ jobId: "greenhouse:acme:1", dismissedAt: null })).toBe("matched");
    expect(inboxPlacement({ jobId: null, dismissedAt: null })).toBe("unmatched");
    expect(inboxPlacement({ jobId: null, dismissedAt: "2026-12-16T00:00:00.000Z" })).toBe(
      "dismissed",
    );
  });
});

describe("schemas", () => {
  it("rejects an unknown action type", () => {
    expect(InboxAction.safeParse({ type: "retry" }).success).toBe(false);
  });

  it("bounds the code length", () => {
    const base = {
      messageId: "m1",
      receivedAt: "2026-12-16T00:00:00.000Z",
      ats: "greenhouse",
      companyHint: null,
      jobId: null,
    };
    expect(VerificationCode.safeParse({ ...base, code: "123" }).success).toBe(false);
    expect(VerificationCode.safeParse({ ...base, code: "Ab12Cd34" }).success).toBe(true);
  });
});
