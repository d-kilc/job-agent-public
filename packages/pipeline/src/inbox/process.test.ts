import {
  newApplication,
  type Application,
  type ApplicationStatus,
  type LlmStepResult,
  type SubmissionAttempt,
} from "@job-agent/core";
import { createMemoryStore, type Store } from "@job-agent/store";
import { describe, expect, it, vi } from "vitest";
import { EMAIL_FIXTURES, inbound } from "../__fixtures__/emails.ts";
import { makeJob, NOW } from "../__fixtures__/job.ts";
import { recordingLogger } from "../log.ts";
import { jobIdsFromLinks } from "./match.ts";
import {
  dismissEmail,
  linkEmail,
  processInboundEmail,
  type EmailClassifier,
  type InboxDeps,
  type LlmEmailClassification,
} from "./process.ts";
import { verificationCodeFor } from "./verification.ts";

const fixture = (name: string) => {
  const found = EMAIL_FIXTURES.find((f) => f.name === name);
  if (found === undefined) throw new Error(name);
  return { ...found.email, messageId: `${found.email.messageId}-${String(Math.random())}` };
};

async function seed(
  store: Store,
  options: {
    externalId?: string;
    companyToken?: string;
    companyName?: string;
    title?: string;
    status: ApplicationStatus;
    lease?: Application["lease"];
  },
): Promise<Application> {
  const job = makeJob({
    id: `greenhouse:${options.companyToken ?? "acme"}:${options.externalId ?? "1001"}`,
    externalId: options.externalId ?? "1001",
    companyToken: options.companyToken ?? "acme",
    companyName: options.companyName ?? "Acme",
    title: options.title ?? "Senior Software Engineer",
  });
  await store.jobs.create(job);
  const app: Application = {
    ...newApplication(job.id, "2026-12-14T00:00:00.000Z"),
    status: options.status,
    lease: options.lease ?? null,
  };
  await store.applications.create(app);
  return app;
}

function deps(store: Store, extra: Partial<InboxDeps> = {}): InboxDeps {
  return { store, now: () => NOW, ...extra };
}

function attempt(jobId: string, overrides: Partial<SubmissionAttempt>): SubmissionAttempt {
  return {
    jobId,
    startedAt: "2026-12-15T10:00:00.000Z",
    owner: "runner-1",
    revision: 1,
    finishedAt: "2026-12-15T10:05:00.000Z",
    outcome: "needs_attention",
    reason: "unknown_outcome",
    fieldKeys: [],
    evidence: "after clicking submit: nothing recognisable",
    artifacts: { beforeSubmit: null, afterSubmit: null, trace: null },
    ...overrides,
  };
}

describe("processInboundEmail: status changes", () => {
  it("a rules-classified rejection moves submitted → rejected with actor email", async () => {
    const store = createMemoryStore();
    const app = await seed(store, { status: "submitted" });
    const result = await processInboundEmail(deps(store), fixture("rejection: other candidates"));
    expect(result.outcome).toBe("processed");
    const stored = await store.applications.get(app.jobId);
    expect(stored?.status).toBe("rejected");
    expect(stored?.history.at(-1)).toMatchObject({
      from: "submitted",
      to: "rejected",
      actor: "email",
    });
    const [event] = await store.inbox.listForJob(app.jobId);
    expect(event).toMatchObject({
      kind: "rejection",
      classifiedBy: "rules",
      matchedBy: "company_title",
      action: { type: "status_changed", from: "submitted", to: "rejected" },
    });
  });

  it("an interview request moves submitted → interviewing and alerts", async () => {
    const store = createMemoryStore();
    const app = await seed(store, { status: "submitted" });
    const alert = vi.fn(() => Promise.resolve());
    await processInboundEmail(deps(store, { alert }), fixture("interview: schedule a call"));
    expect((await store.applications.get(app.jobId))?.status).toBe("interviewing");
    expect(alert).toHaveBeenCalledOnce();
  });

  it("a rejection after an interview moves interviewing → rejected", async () => {
    const store = createMemoryStore();
    const app = await seed(store, { status: "interviewing" });
    await processInboundEmail(deps(store), fixture("rejection: other candidates"));
    expect((await store.applications.get(app.jobId))?.status).toBe("rejected");
  });

  it("a confirmation of a submitted application changes nothing", async () => {
    const store = createMemoryStore();
    const app = await seed(store, { status: "submitted" });
    await processInboundEmail(deps(store), fixture("greenhouse confirmation"));
    expect((await store.applications.get(app.jobId))?.status).toBe("submitted");
    expect((await store.inbox.listForJob(app.jobId))[0]?.action).toEqual({
      type: "none",
      why: "already submitted",
    });
  });

  it("an embedded instruction is only data: a confirmation stays a confirmation", async () => {
    const store = createMemoryStore();
    const app = await seed(store, { status: "submitted" });
    await processInboundEmail(deps(store), fixture("an embedded instruction is only data"));
    expect((await store.applications.get(app.jobId))?.status).toBe("submitted");
  });

  it("is idempotent: a redelivered message changes nothing twice", async () => {
    const store = createMemoryStore();
    const app = await seed(store, { status: "submitted" });
    const email = fixture("rejection: other candidates");
    await processInboundEmail(deps(store), email);
    expect(await processInboundEmail(deps(store), email)).toEqual({
      outcome: "duplicate",
      id: email.messageId,
    });
    expect((await store.applications.get(app.jobId))?.history).toHaveLength(1);
  });
});

describe("processInboundEmail: match strength", () => {
  it("a company-only match (no job link, no title) only suggests the change", async () => {
    const store = createMemoryStore();
    const app = await seed(store, {
      status: "submitted",
      companyToken: "globex",
      companyName: "Globex",
      title: "Data Engineer",
    });
    const email = fixture("rejection: not moving forward");
    await processInboundEmail(deps(store), email);
    expect((await store.applications.get(app.jobId))?.status).toBe("submitted");
    expect(await store.inbox.get(email.messageId)).toMatchObject({
      matchedBy: "company",
      action: { type: "suggested", to: "rejected" },
    });
  });
});

describe("processInboundEmail: invariant 2 (D-029)", () => {
  it("never moves an application out of submitting, whatever the email says", async () => {
    for (const name of [
      "greenhouse confirmation",
      "rejection: other candidates",
      "interview: schedule a call",
    ]) {
      const store = createMemoryStore();
      const app = await seed(store, {
        status: "submitting",
        lease: {
          owner: "runner-1",
          expiresAt: "2026-12-15T12:10:00.000Z",
          attemptStartedAt: "2026-12-15T11:55:00.000Z",
        },
      });
      await processInboundEmail(deps(store), fixture(name));
      const stored = await store.applications.get(app.jobId);
      expect(stored?.status).toBe("submitting");
      expect(stored?.lease).toEqual(app.lease);
      expect((await store.inbox.listForJob(app.jobId))[0]?.action.type).toBe("none");
    }
  });

  it("after an unclear attempt, a confirmation only suggests submitted", async () => {
    const store = createMemoryStore();
    const app = await seed(store, { status: "needs_attention" });
    await store.attempts.put(attempt(app.jobId, {}));
    await processInboundEmail(deps(store), fixture("greenhouse confirmation"));
    expect((await store.applications.get(app.jobId))?.status).toBe("needs_attention");
    expect((await store.inbox.listForJob(app.jobId))[0]?.action).toMatchObject({
      type: "suggested",
      to: "submitted",
    });
  });
});

describe("matching", () => {
  it("an ATS job link wins over the company name", async () => {
    const store = createMemoryStore();
    await seed(store, { status: "submitted", externalId: "1001" });
    const linked = await seed(store, {
      status: "submitted",
      externalId: "2002",
      title: "Data Engineer",
    });
    const email = inbound({
      subject: "Thank you for applying to Acme",
      text: "Thanks for applying! View the job: https://job-boards.greenhouse.io/acme/jobs/2002?gh_src=x",
    });
    await processInboundEmail(deps(store), email);
    expect((await store.inbox.get(email.messageId))?.jobId).toBe(linked.jobId);
    expect((await store.inbox.get(email.messageId))?.matchedBy).toBe("job_link");
  });

  it("two applications at the company with no title to tell them apart stay unmatched", async () => {
    const store = createMemoryStore();
    const a = await seed(store, {
      status: "submitted",
      externalId: "1",
      title: "Backend Engineer",
    });
    const b = await seed(store, { status: "submitted", externalId: "2", title: "Data Engineer" });
    const email = fixture("rejection: not moving forward");
    // A Globex rejection, but both applications are at Acme: no match at all.
    await processInboundEmail(deps(store), email);
    expect((await store.inbox.get(email.messageId))?.jobId).toBeNull();

    const acme = inbound({
      subject: "Your application to Acme",
      text: "Unfortunately, we won't be moving forward with your application.",
    });
    await processInboundEmail(deps(store), acme);
    const event = await store.inbox.get(acme.messageId);
    expect(event).toMatchObject({ jobId: null, candidates: [a.jobId, b.jobId].sort() });
    expect((await store.applications.get(a.jobId))?.status).toBe("submitted");
    expect((await store.inbox.list("unmatched")).map((e) => e.id)).toContain(acme.messageId);
  });

  it("the title breaks a tie between two applications at one company", async () => {
    const store = createMemoryStore();
    await seed(store, { status: "submitted", externalId: "1", title: "Data Engineer" });
    const right = await seed(store, { status: "submitted", externalId: "2" });
    await processInboundEmail(deps(store), fixture("rejection: other candidates"));
    expect((await store.applications.get(right.jobId))?.status).toBe("rejected");
  });

  it("reads job ids from Greenhouse, Lever and Ashby links", () => {
    expect(
      jobIdsFromLinks(
        "a https://boards.greenhouse.io/acme/jobs/123 b https://jobs.lever.co/globex/0a1b2c3d-1111-2222-3333-444455556666 c https://example.com/x",
      ),
    ).toEqual(["greenhouse:acme:123", "lever:globex:0a1b2c3d-1111-2222-3333-444455556666"]);
  });
});

describe("the LLM fallback", () => {
  const classifier = (output: LlmEmailClassification) =>
    vi.fn<EmailClassifier>(() =>
      Promise.resolve({
        output,
        model: "claude-opus-5-5",
        promptVersion: "classify-email/v1",
        usage: {
          inputTokens: 1,
          outputTokens: 1,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          costUsd: 0.01,
        },
        attempts: 1,
        durationMs: 5,
      } satisfies LlmStepResult<LlmEmailClassification>),
    );
  const budget = { limitUsd: 5, plannedCallUsd: 0.02 };

  it("classifies what no rule claims, but only suggests the status change", async () => {
    const store = createMemoryStore();
    const app = await seed(store, { status: "submitted" });
    const classify = classifier({ kind: "rejection", company: "Acme", jobTitle: null });
    await processInboundEmail(deps(store, { classify, budget }), fixture("a reply no rule claims"));
    expect(classify).toHaveBeenCalledOnce();
    expect((await store.applications.get(app.jobId))?.status).toBe("submitted");
    const [event] = await store.inbox.listForJob(app.jobId);
    expect(event).toMatchObject({
      classifiedBy: "llm",
      kind: "rejection",
      action: { type: "suggested", to: "rejected" },
    });
    expect(event?.llm?.model).toBe("claude-opus-5-5");
    expect((await store.counters.llmSpend("2026-12-15")).costUsd).toBeCloseTo(0.01);
  });

  it("never yields a code: a model's verification_code becomes other", async () => {
    const store = createMemoryStore();
    await seed(store, { status: "submitted" });
    const classify = classifier({ kind: "verification_code", company: "Acme", jobTitle: null });
    const email = fixture("a reply no rule claims");
    await processInboundEmail(deps(store, { classify, budget }), email);
    expect((await store.inbox.get(email.messageId))?.kind).toBe("other");
    expect(await store.codes.listSince("2026-01-01T00:00:00.000Z", NOW)).toEqual([]);
  });

  it("is not called for mail unrelated to any application, nor past the budget", async () => {
    const store = createMemoryStore();
    await seed(store, { status: "submitted" });
    const classify = classifier({ kind: "other", company: null, jobTitle: null });
    await processInboundEmail(
      deps(store, { classify, budget }),
      fixture("a newsletter no rule claims"),
    );
    expect(classify).not.toHaveBeenCalled();

    await store.counters.addLlmSpend("2026-12-15", 5, 1);
    const log = recordingLogger();
    const email = fixture("a reply no rule claims");
    await processInboundEmail(deps(store, { classify, budget, log }), email);
    expect(classify).not.toHaveBeenCalled();
    expect((await store.inbox.get(email.messageId))?.classifiedBy).toBe("none");
  });

  it("a failing model leaves the email `other`, not lost", async () => {
    const store = createMemoryStore();
    await seed(store, { status: "submitted" });
    const classify = vi.fn<EmailClassifier>(() => Promise.reject(new Error("overloaded")));
    const email = fixture("a reply no rule claims");
    await processInboundEmail(deps(store, { classify, budget }), email);
    expect((await store.inbox.get(email.messageId))?.kind).toBe("other");
  });
});

describe("verification codes", () => {
  const lease = {
    owner: "runner-1",
    expiresAt: "2026-12-15T12:10:00.000Z",
    attemptStartedAt: "2026-12-15T11:55:00.000Z",
  };

  it("relays a code that arrived during the attempt to the lease holder only", async () => {
    const store = createMemoryStore();
    const app = await seed(store, { status: "submitting", lease });
    await processInboundEmail(deps(store), fixture("greenhouse security code"));
    const event = (await store.inbox.listForJob(app.jobId))[0];
    expect(event?.action).toEqual({ type: "code_stored" });

    expect(await verificationCodeFor(deps(store), app.jobId, "runner-1")).toEqual({
      lease: "held",
      code: "q7Rk2PzX",
      receivedAt: "2026-12-15T12:00:00.000Z",
    });
    expect(await verificationCodeFor(deps(store), app.jobId, "someone-else")).toEqual({
      lease: "lost",
      code: null,
      receivedAt: null,
    });
  });

  it("ignores codes from before the attempt, for another company, or matched to another job", async () => {
    const store = createMemoryStore();
    const app = await seed(store, { status: "submitting", lease });
    const base = { ats: "greenhouse" as const, jobId: null };
    await store.codes.put({
      ...base,
      messageId: "early",
      receivedAt: "2026-12-15T11:50:00.000Z",
      code: "111111",
      companyHint: "Acme",
    });
    await store.codes.put({
      ...base,
      messageId: "globex",
      receivedAt: "2026-12-15T11:58:00.000Z",
      code: "222222",
      companyHint: "Globex",
    });
    await store.codes.put({
      ...base,
      messageId: "other-job",
      receivedAt: "2026-12-15T11:59:00.000Z",
      code: "333333",
      companyHint: "Acme",
      jobId: "greenhouse:acme:9",
    });
    expect((await verificationCodeFor(deps(store), app.jobId, "runner-1")).code).toBeNull();
    await store.codes.put({
      ...base,
      messageId: "unknown-company",
      receivedAt: "2026-12-15T11:59:30.000Z",
      code: "444444",
      companyHint: null,
    });
    expect((await verificationCodeFor(deps(store), app.jobId, "runner-1")).code).toBe("444444");
  });
});

describe("link and dismiss", () => {
  it("linking attaches the email and suggests what it would have done, without changing status", async () => {
    const store = createMemoryStore();
    const app = await seed(store, {
      status: "submitted",
      companyName: "Umbrella",
      companyToken: "umbrella",
    });
    const email = fixture("rejection: not moving forward");
    await processInboundEmail(deps(store), email);
    const result = await linkEmail(deps(store), email.messageId, app.jobId);
    expect(result).toMatchObject({
      outcome: "ok",
      event: { jobId: app.jobId, matchedBy: "user", action: { type: "suggested", to: "rejected" } },
    });
    expect((await store.applications.get(app.jobId))?.status).toBe("submitted");
    expect(await linkEmail(deps(store), email.messageId, app.jobId)).toEqual({
      outcome: "conflict",
    });
    expect(await linkEmail(deps(store), "nope", app.jobId)).toEqual({ outcome: "not_found" });
  });

  it("dismisses an unmatched email once; a dismissed email can still be linked", async () => {
    const store = createMemoryStore();
    const app = await seed(store, {
      status: "submitted",
      companyName: "Umbrella",
      companyToken: "umbrella",
    });
    const email = fixture("a newsletter no rule claims");
    await processInboundEmail(deps(store), email);
    expect((await dismissEmail(deps(store), email.messageId)).outcome).toBe("ok");
    expect((await dismissEmail(deps(store), email.messageId)).outcome).toBe("conflict");
    expect((await store.inbox.list("dismissed")).map((e) => e.id)).toEqual([email.messageId]);
    expect((await linkEmail(deps(store), email.messageId, app.jobId)).outcome).toBe("ok");
    expect(await linkEmail(deps(store), email.messageId, "greenhouse:acme:404")).toEqual({
      outcome: "conflict",
    });
  });
});
