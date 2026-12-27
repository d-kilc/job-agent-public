import { readFileSync } from "node:fs";
import { join } from "node:path";
import { newApplication, type Application, type InboxEvent } from "@job-agent/core";
import { recordingLogger } from "@job-agent/pipeline";
import { createMemoryStore, inboxRawKey, type Store } from "@job-agent/store";
import type { SESEvent } from "aws-lambda";
import { describe, expect, it, vi } from "vitest";
import { createInboxHandler, interviewAlert } from "./handler.ts";
import { parseRawEmail } from "./parse.ts";

const FORWARDER = "alex@example.com";
const fixture = (name: string) => readFileSync(join(import.meta.dirname, "__fixtures__", name));

function sesEvent(
  messageId: string,
  over: { source?: string; spam?: string; virus?: string; spf?: string; dkim?: string } = {},
): SESEvent {
  const verdict = (status: string) => ({ status });
  return {
    Records: [
      {
        eventSource: "aws:ses",
        eventVersion: "1.0",
        ses: {
          mail: {
            messageId,
            timestamp: "2026-12-15T12:00:00.000Z",
            source: over.source ?? "alex+caf_=jobs=in.example.com@example.com",
            destination: ["jobs@in.example.com"],
            headersTruncated: false,
            headers: [],
            commonHeaders: { returnPath: "", date: "", messageId, from: [], to: [] },
          },
          receipt: {
            timestamp: "2026-12-15T12:00:00.000Z",
            processingTimeMillis: 100,
            recipients: ["jobs@in.example.com"],
            spamVerdict: verdict(over.spam ?? "PASS"),
            virusVerdict: verdict(over.virus ?? "PASS"),
            spfVerdict: verdict(over.spf ?? "PASS"),
            dkimVerdict: verdict(over.dkim ?? "PASS"),
            dmarcVerdict: verdict("PASS"),
            action: { type: "Lambda", functionArn: "arn", invocationType: "Event" },
          },
        },
      },
    ],
  } as unknown as SESEvent;
}

async function seed(
  store: Store,
  status: Application["status"],
  lease: Application["lease"] = null,
) {
  const jobId = "greenhouse:acme:1001";
  await store.jobs.create({
    id: jobId,
    ats: "greenhouse",
    companyToken: "acme",
    companyName: "Acme",
    externalId: "1001",
    title: "Senior Software Engineer",
    locations: [],
    workplaceType: "remote",
    employmentType: "full_time",
    department: null,
    postingUrl: "https://boards.greenhouse.io/acme/jobs/1001",
    applyUrl: "https://boards.greenhouse.io/acme/jobs/1001",
    descriptionText: "",
    descriptionHtml: "",
    compensation: null,
    postedAt: null,
    contentHash: "h",
    firstSeenAt: "2026-12-01T00:00:00.000Z",
    lastSeenAt: "2026-12-01T00:00:00.000Z",
  });
  await store.applications.create({
    ...newApplication(jobId, "2026-12-14T00:00:00.000Z"),
    status,
    lease,
  });
  return jobId;
}

function setup(store: Store, extra: { alert?: (e: InboxEvent) => Promise<void> } = {}) {
  const log = recordingLogger();
  const counts: Record<string, number> = {};
  const handler = createInboxHandler({
    store,
    now: () => new Date("2026-12-15T12:00:01.000Z"),
    log,
    metrics: {
      count: (name, value = 1) => {
        counts[name] = (counts[name] ?? 0) + value;
      },
      usd: () => undefined,
      flush: () => undefined,
    },
    forwarder: FORWARDER,
    ...extra,
  });
  return { handler, log, counts };
}

describe("parseRawEmail", () => {
  it("turns an HTML-only email into text, never keeping markup", async () => {
    const email = await parseRawEmail(fixture("security-code.eml"), {
      messageId: "m1",
      receivedAt: "2026-12-15T12:00:00.000Z",
    });
    expect(email).toMatchObject({
      fromAddress: "no-reply@us.greenhouse-mail.io",
      fromName: "Acme",
      subject: "Security code for your application to Acme",
      sentAt: "2026-12-15T11:59:58.000Z",
    });
    expect(email.text).toContain("q7Rk2PzX");
    expect(email.text).not.toMatch(/<[a-z]/i);
    expect(email.text).not.toContain("pixel.gif");
  });

  it("prefers the text part of a multipart email", async () => {
    const email = await parseRawEmail(fixture("rejection.eml"), {
      messageId: "m2",
      receivedAt: "2026-12-15T12:00:00.000Z",
    });
    expect(email.text).toContain("move forward with other candidates");
    expect(email.text).not.toContain("script");
  });
});

describe("createInboxHandler", () => {
  it("stores the code from a forwarded security-code email for the runner", async () => {
    const store = createMemoryStore();
    const jobId = await seed(store, "submitting", {
      owner: "runner-1",
      expiresAt: "2026-12-15T12:10:00.000Z",
      attemptStartedAt: "2026-12-15T11:55:00.000Z",
    });
    await store.objects.putBytes(
      inboxRawKey("ses-1"),
      fixture("security-code.eml"),
      "message/rfc822",
    );
    const { handler, counts } = setup(store);
    expect(await handler(sesEvent("ses-1"))).toEqual([
      { messageId: "ses-1", outcome: "processed" },
    ]);
    const codes = await store.codes.listSince(
      "2026-12-15T11:55:00.000Z",
      new Date("2026-12-15T12:00:01Z"),
    );
    expect(codes).toEqual([expect.objectContaining({ code: "q7Rk2PzX", jobId })]);
    expect(counts.VerificationCodesStored).toBe(1);
  });

  it("rejects a submitted application from a real-shaped email, and logs no content", async () => {
    const store = createMemoryStore();
    const jobId = await seed(store, "submitted");
    await store.objects.putBytes(inboxRawKey("ses-2"), fixture("rejection.eml"), "message/rfc822");
    const { handler, log } = setup(store);
    await handler(sesEvent("ses-2"));
    expect((await store.applications.get(jobId))?.status).toBe("rejected");
    const logged = JSON.stringify(log.lines);
    expect(logged).not.toContain("Acme");
    expect(logged).not.toContain("example.com");
    expect(logged).not.toContain("careful consideration");
  });

  it.each([
    ["spam", { spam: "FAIL" }, "spam_verdict"],
    ["a virus", { virus: "FAIL" }, "virus_verdict"],
    [
      "mail not relayed by your forwarding filter",
      { source: "attacker@example.org" },
      "not_forwarded",
    ],
    ["an unauthenticated envelope", { spf: "FAIL", dkim: "PASS" }, "sender_unauthenticated"],
  ])("refuses %s without reading it", async (_name, over, reason) => {
    const store = createMemoryStore();
    const jobId = await seed(store, "submitted");
    await store.objects.putBytes(inboxRawKey("ses-3"), fixture("rejection.eml"), "message/rfc822");
    const { handler } = setup(store);
    expect(await handler(sesEvent("ses-3", over))).toEqual([
      { messageId: "ses-3", outcome: "refused", reason },
    ]);
    expect((await store.applications.get(jobId))?.status).toBe("submitted");
    expect(await store.inbox.get("ses-3")).toBeNull();
  });

  it("throws on a missing raw object, so the failure queue and its alarm surface it", async () => {
    const { handler, log } = setup(createMemoryStore());
    await expect(handler(sesEvent("gone"))).rejects.toThrow("raw email gone is missing");
    expect(log.lines.some((l) => l.level === "error")).toBe(true);
  });

  it("alerts on an interview request", async () => {
    const store = createMemoryStore();
    await seed(store, "submitted");
    const raw = [
      "From: Jordan <jordan@acme.example>",
      "Subject: Next steps with Acme",
      "Content-Type: text/plain",
      "",
      "Hi Alex, we'd love to schedule a call about the Senior Software Engineer role.",
    ].join("\r\n");
    await store.objects.putBytes(
      inboxRawKey("ses-4"),
      new TextEncoder().encode(raw),
      "message/rfc822",
    );
    const alert = vi.fn(() => Promise.resolve());
    const { handler } = setup(store, { alert });
    await handler(sesEvent("ses-4"));
    expect(alert).toHaveBeenCalledOnce();
  });
});

describe("interviewAlert", () => {
  it("carries a link and no email content", () => {
    const alert = interviewAlert("https://d1.cloudfront.net/", {
      jobId: "greenhouse:acme:1001",
      subject: "Secret subject",
    } as InboxEvent);
    expect(alert.message).toContain(
      "https://d1.cloudfront.net/applications/greenhouse%3Aacme%3A1001",
    );
    expect(alert.message).not.toContain("Secret");
  });
});
