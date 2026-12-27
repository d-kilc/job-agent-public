import type {
  ApplicationPacket,
  ClaimResponse,
  HeartbeatResponse,
  RunnerResultRequest,
} from "@job-agent/core";
import { describe, expect, it } from "vitest";
import type { ApplyAdapter, FormSnapshot, SubmitOutcome } from "./adapters/types.ts";
import type { RunnerApi } from "./api.ts";
import type { Session } from "./browser.ts";
import { processPacket, runOnce, type RunDeps } from "./run.ts";

/**
 * The safety rules (docs/runner.md#safety-rules) with a scripted adapter and API, no browser.
 * Each test asserts what was reported and, above all, whether submit was ever clicked.
 */

const PACKET: ApplicationPacket = {
  jobId: "greenhouse:acme:1001",
  ats: "greenhouse",
  applyUrl: "https://boards.greenhouse.io/acme/jobs/1001",
  title: "Senior Software Engineer",
  companyName: "Acme",
  revision: 1,
  attemptStartedAt: "2026-12-15T12:00:00.000Z",
  leaseExpiresAt: "2026-12-15T12:15:00.000Z",
  expectedQuestions: null,
  plan: [
    {
      fieldKey: "first_name",
      label: "First Name",
      kind: "text",
      required: true,
      value: "Jordan",
      document: null,
    },
    {
      fieldKey: "resume",
      label: "Resume",
      kind: "file",
      required: true,
      value: "resume",
      document: "resume",
    },
  ],
  documents: { resume: "https://bucket.example/resume.pdf?get", coverLetter: null },
  artifactUploadUrls: {
    beforeSubmit: "https://bucket.example/before.png?put",
    afterSubmit: "https://bucket.example/after.png?put",
    trace: "https://bucket.example/trace.zip?put",
  },
};

const LIVE_FORM: FormSnapshot = {
  url: PACKET.applyUrl,
  fields: [
    {
      key: "first_name",
      label: "First Name",
      kind: "text",
      required: true,
      options: [],
      derived: false,
    },
    { key: "resume", label: "Resume", kind: "file", required: true, options: [], derived: false },
  ],
};

interface Script {
  open?: "form" | "closed" | Error;
  snapshot?: FormSnapshot;
  fillFails?: { key: string; reason: string }[];
  fillThrows?: Error;
  submit?: SubmitOutcome | Error;
  /** What `observe` answers on each poll while waiting for a human. */
  observe?: SubmitOutcome[];
  heartbeat?: HeartbeatResponse | Error;
  resultFails?: boolean;
  /** What the code lookup answers on each call (null: no code yet); repeats the last. */
  codes?: (string | null)[];
  /** What the page shows after each entered code. */
  afterCode?: SubmitOutcome[];
}

function harness(script: Script = {}) {
  const calls: string[] = [];
  const reported: RunnerResultRequest[] = [];
  const uploaded: string[] = [];
  const notified: string[] = [];
  const observations = [...(script.observe ?? [])];
  const afterCode = [...(script.afterCode ?? [])];
  const codes = [...(script.codes ?? [null])];
  const adapter: ApplyAdapter = {
    ats: "greenhouse",
    submissionHosts: ["greenhouse.io"],
    canHandle: () => true,
    open: () => {
      calls.push("open");
      const result = script.open ?? "form";
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    },
    inspect: () => {
      calls.push("inspect");
      return Promise.resolve(script.snapshot ?? LIVE_FORM);
    },
    fill: () => {
      calls.push("fill");
      if (script.fillThrows) return Promise.reject(script.fillThrows);
      const failed = script.fillFails ?? [];
      return Promise.resolve({
        filled: PACKET.plan.map((p) => p.fieldKey).filter((k) => !failed.some((f) => f.key === k)),
        failed,
      });
    },
    submit: () => {
      calls.push("submit");
      const result = script.submit ?? {
        kind: "confirmed",
        evidence: `${PACKET.applyUrl}/confirmation`,
      };
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    },
    observe: () => {
      calls.push("observe");
      return Promise.resolve(observations.shift() ?? { kind: "challenge" });
    },
    enterCode: (_page, code) => {
      calls.push(`enterCode ${code}`);
      return Promise.resolve(
        afterCode.shift() ?? { kind: "confirmed", evidence: `${PACKET.applyUrl}/confirmation` },
      );
    },
  };
  const session: Session = {
    page: { url: () => PACKET.applyUrl } as unknown as Session["page"],
    screenshot: (path) => {
      calls.push(`screenshot ${path.split("/").pop() ?? ""}`);
      return Promise.resolve();
    },
    startTrace: () => Promise.resolve(),
    stopTrace: () => Promise.resolve(),
    close: () => {
      calls.push("close");
      return Promise.resolve();
    },
  };
  const api: RunnerApi = {
    heartbeat: () =>
      Promise.resolve({
        submissionsEnabled: true,
        pipelineEnabled: true,
        approved: 1,
        submitting: 0,
        submissionsToday: 0,
        dailySubmissionCap: 10,
        runner: { lastHeartbeatAt: null, lastClaimAt: null, runnerVersion: null },
      }),
    status: () => Promise.reject(new Error("unused")),
    claim: () => Promise.reject(new Error("unused")),
    heartbeatApplication: () => {
      calls.push("heartbeat");
      const result = script.heartbeat ?? {
        lease: "held",
        leaseExpiresAt: PACKET.leaseExpiresAt,
        submissionsEnabled: true,
      };
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    },
    verificationCode: () => {
      const code = codes.length > 1 ? (codes.shift() ?? null) : (codes[0] ?? null);
      return Promise.resolve({
        lease: "held",
        code,
        receivedAt: code === null ? null : "2026-12-15T12:01:00.000Z",
      });
    },
    result: (_jobId, body) => {
      calls.push(`result ${body.outcome}`);
      if (script.resultFails) return Promise.reject(new Error("ECONNREFUSED"));
      reported.push(body);
      return Promise.resolve({ attempt: {} as never, application: {} as never });
    },
  };
  const deps: RunDeps = {
    api,
    openSession: () => Promise.resolve(session),
    adapterFor: () => adapter,
    transfer: {
      download: () => Promise.resolve(),
      upload: (url) => {
        uploaded.push(url);
        return Promise.resolve();
      },
    },
    notify: (_title, message) => {
      notified.push(message);
      return Promise.resolve();
    },
    withTempDir: (work) => work("/tmp/attempt"),
    sleep: () => Promise.resolve(),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    waits: { challengeMs: 15, codeMs: 15, pollMs: 5, heartbeatMs: 10 },
    runnerVersion: "test",
  };
  return { deps, calls, reported, uploaded, notified, api };
}

const clicked = (calls: string[]) => calls.includes("submit");

describe("processPacket", () => {
  it("submits a matching form under a held lease and reports it with both screenshots", async () => {
    const { deps, calls, reported, uploaded } = harness();
    const result = await processPacket(deps, PACKET);
    expect(result.kind).toBe("reported");
    expect(reported).toEqual([
      {
        outcome: "submitted",
        evidence: `${PACKET.applyUrl}/confirmation`,
        artifacts: { beforeSubmit: true, afterSubmit: true, trace: true },
      },
    ]);
    // Order: inspect and fill, evidence, the lease check, only then submit.
    expect(calls).toEqual([
      "open",
      "inspect",
      "fill",
      "screenshot beforeSubmit.png",
      "heartbeat",
      "submit",
      "screenshot afterSubmit.png",
      "result submitted",
      "close",
    ]);
    // The trace is uploaded just before the result, so the attempt records its key.
    expect(uploaded).toEqual([
      PACKET.artifactUploadUrls.beforeSubmit,
      PACKET.artifactUploadUrls.afterSubmit,
      PACKET.artifactUploadUrls.trace,
    ]);
  });

  it("never submits without a held lease (rule 1): a lost lease aborts and reports nothing", async () => {
    const { deps, calls, reported } = harness({
      heartbeat: { lease: "lost", leaseExpiresAt: null, submissionsEnabled: true },
    });
    const result = await processPacket(deps, PACKET);
    expect(result).toEqual({ kind: "aborted", why: "the lease was lost before submit" });
    expect(clicked(calls)).toBe(false);
    expect(reported).toEqual([]);
  });

  it("never submits once the kill switch is off (rule 1), and says so", async () => {
    const { deps, calls, reported } = harness({
      heartbeat: {
        lease: "held",
        leaseExpiresAt: PACKET.leaseExpiresAt,
        submissionsEnabled: false,
      },
    });
    await processPacket(deps, PACKET);
    expect(clicked(calls)).toBe(false);
    expect(reported[0]).toMatchObject({
      outcome: "needs_attention",
      reason: "error",
      evidence: "submissions were switched off before submit; nothing was clicked",
    });
  });

  it("stops with form_changed when the live form differs from the reviewed one (rule 2)", async () => {
    const { deps, calls, reported } = harness({
      snapshot: {
        ...LIVE_FORM,
        fields: [
          ...LIVE_FORM.fields,
          {
            key: "question_9",
            label: "Why?",
            kind: "textarea",
            required: true,
            options: [],
            derived: false,
          },
        ],
      },
    });
    await processPacket(deps, PACKET);
    expect(calls).not.toContain("fill");
    expect(clicked(calls)).toBe(false);
    expect(reported[0]).toMatchObject({
      outcome: "needs_attention",
      reason: "form_changed",
      fieldKeys: ["question_9"],
      evidence: "required field question_9 is not in the plan",
      artifacts: { beforeSubmit: true, afterSubmit: false },
    });
  });

  it("stops with fill_failed when a planned field could not be set (rule 2)", async () => {
    const { deps, calls, reported } = harness({
      fillFails: [{ key: "resume", reason: "the file was not attached" }],
    });
    await processPacket(deps, PACKET);
    expect(clicked(calls)).toBe(false);
    expect(reported[0]).toMatchObject({
      outcome: "needs_attention",
      reason: "fill_failed",
      fieldKeys: ["resume"],
      evidence: "resume: the file was not attached",
    });
  });

  it("reports closed when the posting is gone, without filling anything", async () => {
    const { deps, calls, reported } = harness({ open: "closed" });
    await processPacket(deps, PACKET);
    expect(calls).not.toContain("inspect");
    expect(reported[0]).toMatchObject({ outcome: "closed" });
  });

  it("turns a crash after clicking submit into needs_attention, never a retry (rule 3)", async () => {
    const { deps, calls, reported } = harness({ submit: new Error("page crashed") });
    const result = await processPacket(deps, PACKET);
    expect(result.kind).toBe("reported");
    expect(calls.filter((c) => c === "submit")).toHaveLength(1);
    expect(reported).toHaveLength(1);
    expect(reported[0]).toMatchObject({
      outcome: "needs_attention",
      reason: "error",
      evidence: "after clicking submit: Error: page crashed",
      artifacts: { beforeSubmit: true, afterSubmit: true },
    });
  });

  it("turns a crash before submit into needs_attention with the step named", async () => {
    const { deps, calls, reported } = harness({
      fillThrows: new Error("Timeout 30000ms exceeded"),
    });
    await processPacket(deps, PACKET);
    expect(clicked(calls)).toBe(false);
    expect(reported[0]).toMatchObject({
      reason: "error",
      evidence: "before clicking submit: Error: Timeout 30000ms exceeded",
    });
  });

  it("hands a challenge to a human and continues when they complete it (rule 4)", async () => {
    const { deps, reported, notified, calls } = harness({
      submit: { kind: "challenge" },
      observe: [{ kind: "challenge" }, { kind: "confirmed", evidence: "Thank you for applying" }],
    });
    await processPacket(deps, PACKET);
    expect(notified).toEqual([
      "Complete the check in the open Chrome window (Acme – Senior Software Engineer).",
    ]);
    expect(reported[0]).toMatchObject({ outcome: "submitted", evidence: "Thank you for applying" });
    // Waiting extends the lease, and never clicks again.
    expect(calls.filter((c) => c === "heartbeat").length).toBeGreaterThanOrEqual(2);
    expect(calls.filter((c) => c === "submit")).toHaveLength(1);
  });

  it("gives up on a challenge after the wait with challenge_timeout", async () => {
    const { deps, reported } = harness({ submit: { kind: "challenge" } });
    await processPacket(deps, PACKET);
    expect(reported[0]).toMatchObject({
      outcome: "needs_attention",
      reason: "challenge_timeout",
      artifacts: { afterSubmit: true },
    });
  });

  it("asks for the emailed code and reports verification_timeout when none is typed", async () => {
    const { deps, reported, notified } = harness({
      submit: { kind: "verification_code" },
      observe: [
        { kind: "verification_code" },
        { kind: "verification_code" },
        { kind: "verification_code" },
      ],
    });
    await processPacket(deps, PACKET);
    expect(notified[0]).toContain("type the emailed security code");
    expect(reported[0]).toMatchObject({ reason: "verification_timeout" });
  });

  it("types a code the inbox relayed, once, and reports the confirmation", async () => {
    const { deps, calls, reported } = harness({
      submit: { kind: "verification_code" },
      observe: [{ kind: "verification_code" }],
      codes: [null, "q7Rk2PzX"],
    });
    await processPacket(deps, PACKET);
    expect(calls.filter((c) => c.startsWith("enterCode"))).toEqual(["enterCode q7Rk2PzX"]);
    expect(reported[0]).toMatchObject({ outcome: "submitted" });
  });

  it("tries each relayed code once: a wrong code waits for a newer one or times out", async () => {
    const { deps, calls, reported } = harness({
      submit: { kind: "verification_code" },
      observe: [
        { kind: "verification_code" },
        { kind: "verification_code" },
        { kind: "verification_code" },
      ],
      codes: ["111111"],
      afterCode: [{ kind: "verification_code" }],
    });
    await processPacket(deps, PACKET);
    expect(calls.filter((c) => c.startsWith("enterCode"))).toEqual(["enterCode 111111"]);
    expect(reported[0]).toMatchObject({ reason: "verification_timeout" });
  });

  it("never asks for a code during a captcha", async () => {
    const { deps, calls } = harness({ submit: { kind: "challenge" }, codes: ["123456"] });
    await processPacket(deps, PACKET);
    expect(calls.some((c) => c.startsWith("enterCode"))).toBe(false);
  });

  it("reports validation errors and unknown outcomes with their evidence", async () => {
    const errors = harness({ submit: { kind: "validation_errors", fields: ["email"] } });
    await processPacket(errors.deps, PACKET);
    expect(errors.reported[0]).toMatchObject({ reason: "validation_errors", fieldKeys: ["email"] });
    const unknown = harness({ submit: { kind: "unknown", url: "https://x.example/odd" } });
    await processPacket(unknown.deps, PACKET);
    expect(unknown.reported[0]).toMatchObject({
      reason: "unknown_outcome",
      evidence: "submit was clicked; the page ended at https://x.example/odd",
    });
  });

  it("reports an error when no adapter drives the ATS", async () => {
    const { deps, reported } = harness();
    deps.adapterFor = () => null;
    await processPacket(deps, { ...PACKET, ats: "lever" });
    expect(reported[0]).toMatchObject({
      reason: "error",
      evidence: "no adapter drives lever forms",
    });
  });

  it("keeps going when an upload fails, and says when the result itself could not be reported", async () => {
    const { deps, reported } = harness();
    deps.transfer.upload = () => Promise.reject(new Error("403"));
    await processPacket(deps, PACKET);
    expect(reported[0]).toMatchObject({
      outcome: "submitted",
      artifacts: { beforeSubmit: false, afterSubmit: false, trace: false },
    });
    const down = harness({ resultFails: true });
    const result = await processPacket(down.deps, PACKET);
    expect(result).toMatchObject({ kind: "report_failed", error: "Error: ECONNREFUSED" });
  });
});

describe("runOnce", () => {
  it("heartbeats, then claims until the API has nothing, up to max", async () => {
    const { deps, api, reported } = harness();
    const outcomes: ClaimResponse[] = [
      { outcome: "claimed", packet: PACKET },
      { outcome: "claimed", packet: { ...PACKET, jobId: "greenhouse:acme:1002" } },
      { outcome: "nothing_approved", packet: null },
    ];
    api.claim = () =>
      Promise.resolve(outcomes.shift() ?? { outcome: "nothing_approved", packet: null });
    const summary = await runOnce(deps, 3);
    expect(summary.attempts.map((a) => a.jobId)).toEqual([
      "greenhouse:acme:1001",
      "greenhouse:acme:1002",
    ]);
    expect(summary.stoppedBecause).toBe("nothing_approved");
    expect(reported).toHaveLength(2);
  });

  it("claims nothing while submissions are disabled (the kill switch stops claims)", async () => {
    const { deps, api, reported } = harness();
    api.claim = () => Promise.resolve({ outcome: "submissions_disabled", packet: null });
    const summary = await runOnce(deps, 3);
    expect(summary.attempts).toEqual([]);
    expect(summary.stoppedBecause).toBe("submissions_disabled");
    expect(reported).toEqual([]);
  });

  it("stops at max", async () => {
    const { deps, api } = harness();
    api.claim = () => Promise.resolve({ outcome: "claimed", packet: PACKET });
    const summary = await runOnce(deps, 1);
    expect(summary.attempts).toHaveLength(1);
    expect(summary.stoppedBecause).toBe("max");
  });
});
