import {
  newApplication,
  type Application,
  type ApplicationPacket,
  type InboundEmail,
} from "@job-agent/core";
import { processInboundEmail, verificationCodeFor } from "@job-agent/pipeline";
import { createMemoryStore } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import type { ApplyAdapter, SubmitOutcome } from "./adapters/types.ts";
import type { RunnerApi } from "./api.ts";
import type { Session } from "./browser.ts";
import { DEFAULT_WAITS, waitForHuman, type RunDeps } from "./run.ts";

/**
 * M8 acceptance: "a verification code reaches the runner within 60 seconds of the email
 * arriving". The runner's real wait loop, the inbox stage and the code lookup the API serves run
 * together on one simulated clock: the email is processed when the clock reaches its arrival
 * (the SES push to the Lambda takes seconds), and we measure when the runner types the code.
 */

const JOB_ID = "greenhouse:acme:1001";
const STARTED = Date.parse("2026-12-15T12:00:00.000Z");
const ARRIVAL_AFTER_MS = 37_000;
/** The inbox Lambda's processing time on top of SES delivery, generously. */
const INBOX_LATENCY_MS = 5_000;

const packet = {
  jobId: JOB_ID,
  companyName: "Acme",
  title: "Senior Software Engineer",
} as ApplicationPacket;

const email = (receivedAt: string): InboundEmail => ({
  messageId: "ses-code-1",
  receivedAt,
  sentAt: null,
  fromAddress: "no-reply@us.greenhouse-mail.io",
  fromName: "Acme",
  subject: "Security code for your application to Acme",
  text: "Copy and paste this code into the security code field on your application:\n\nq7Rk2PzX",
});

describe("verification code relay (M8 acceptance)", () => {
  it("types the emailed code within 60 seconds of the email arriving", async () => {
    let now = STARTED;
    const clock = () => new Date(now);
    const store = createMemoryStore();
    await store.jobs.create({
      id: JOB_ID,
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
    const app: Application = {
      ...newApplication(JOB_ID, "2026-12-14T00:00:00.000Z"),
      status: "submitting",
      lease: {
        owner: "runner-1",
        expiresAt: new Date(STARTED + 15 * 60_000).toISOString(),
        attemptStartedAt: new Date(STARTED).toISOString(),
      },
    };
    await store.applications.create(app);

    let delivered = false;
    const seen: { typedAt: number | null; typed: string | null } = { typedAt: null, typed: null };
    const adapter = {
      observe: () => Promise.resolve<SubmitOutcome>({ kind: "verification_code" }),
      enterCode: (_page: unknown, code: string) => {
        seen.typedAt = now;
        seen.typed = code;
        return Promise.resolve<SubmitOutcome>({ kind: "confirmed", evidence: "/confirmation" });
      },
    } as unknown as ApplyAdapter;
    const api = {
      // What `GET /runner/:jobId/verification-code` serves.
      verificationCode: (jobId: string) =>
        verificationCodeFor({ store, now: clock }, jobId, "runner-1"),
      heartbeatApplication: () =>
        Promise.resolve({ lease: "held", leaseExpiresAt: null, submissionsEnabled: true }),
    } as unknown as RunnerApi;
    const deps = {
      api,
      notify: () => Promise.resolve(),
      log: { info: () => undefined, warn: () => undefined, error: () => undefined },
      waits: DEFAULT_WAITS,
      sleep: async (ms: number) => {
        now += ms;
        if (!delivered && now >= STARTED + ARRIVAL_AFTER_MS + INBOX_LATENCY_MS) {
          delivered = true;
          await processInboundEmail(
            { store, now: clock },
            email(new Date(STARTED + ARRIVAL_AFTER_MS).toISOString()),
          );
        }
      },
    } as unknown as RunDeps;

    const outcome = await waitForHuman(deps, { page: {} } as Session, adapter, packet, {
      kind: "verification_code",
    });

    expect(outcome.kind).toBe("confirmed");
    expect(seen.typed).toBe("q7Rk2PzX");
    if (seen.typedAt === null) throw new Error("the code was never typed");
    const latency = seen.typedAt - (STARTED + ARRIVAL_AFTER_MS);
    expect(latency).toBeLessThanOrEqual(60_000);
    // Inbox latency plus at most one poll interval.
    expect(latency).toBeLessThanOrEqual(INBOX_LATENCY_MS + DEFAULT_WAITS.pollMs);
  });
});
