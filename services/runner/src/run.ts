import { join } from "node:path";
import type {
  ApplicationPacket,
  AttemptFailureReason,
  FillPlan,
  FormQuestions,
  RunnerResultRequest,
  UploadedArtifacts,
} from "@job-agent/core";
import type { ApplyAdapter, LocalFiles, SubmitOutcome } from "./adapters/types.ts";
import type { RunnerApi } from "./api.ts";
import type { Session } from "./browser.ts";
import { compareForm } from "./compare.ts";
import type { Transfer } from "./files.ts";
import type { Notify } from "./notify.ts";
import { failureOf } from "./outcome.ts";

export interface RunLogger {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

export interface Waits {
  /** How long a human gets to complete a captcha or interactive check. */
  challengeMs: number;
  /** How long an emailed code may take: relayed by the inbox (M8), or typed by you. */
  codeMs: number;
  pollMs: number;
  /** How often the lease is extended while waiting. */
  heartbeatMs: number;
}

export const DEFAULT_WAITS: Waits = {
  challengeMs: 10 * 60_000,
  codeMs: 10 * 60_000,
  pollMs: 5_000,
  heartbeatMs: 4 * 60_000,
};

export interface RunDeps {
  api: RunnerApi;
  openSession(): Promise<Session>;
  adapterFor(url: string): ApplyAdapter | null;
  transfer: Transfer;
  notify: Notify;
  /** A fresh directory for one attempt, removed afterwards. */
  withTempDir<T>(work: (dir: string) => Promise<T>): Promise<T>;
  sleep(ms: number): Promise<void>;
  log: RunLogger;
  waits: Waits;
  runnerVersion: string;
}

export type AttemptResult =
  | { kind: "reported"; body: RunnerResultRequest }
  /** The lease was gone before submit: nothing was clicked and nothing is reported. */
  | { kind: "aborted"; why: string }
  /** The outcome could not be reported (the API was unreachable); the sweeper will expire the lease. */
  | { kind: "report_failed"; body: RunnerResultRequest; error: string };

/** Everything a runner can report; the sweeper alone records `lease_expired`. */
export type FailureReason = Exclude<AttemptFailureReason, "lease_expired">;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** A result before the artifact flags are added at report time. */
type ResultBody = DistributiveOmit<RunnerResultRequest, "artifacts">;

type Prepared =
  { ok: true } | { ok: false; reason: FailureReason; evidence: string; fieldKeys: string[] };

const EVIDENCE_MAX = 900;

function describe(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return message.replace(/\s+/g, " ").slice(0, 300);
}

/**
 * Steps 2 and 3 of the run sequence (docs/runner.md#run-sequence), shared with dry-run: open the
 * form, compare it with what was reviewed, fill the plan and read it back. Never submits.
 */
export async function prepareForm(
  session: Session,
  adapter: ApplyAdapter,
  input: { applyUrl: string; plan: FillPlan; questions: FormQuestions | null; files: LocalFiles },
  log: RunLogger,
): Promise<Prepared | { ok: false; reason: "closed" }> {
  const opened = await adapter.open(session.page, input.applyUrl);
  if (opened === "closed") return { ok: false, reason: "closed" };
  const snapshot = await adapter.inspect(session.page);
  log.info("form inspected", {
    fields: snapshot.fields.length,
    required: snapshot.fields.filter((f) => f.required).length,
  });
  const compared = compareForm(snapshot, input.questions, input.plan);
  if (!compared.ok) {
    return {
      ok: false,
      reason: "form_changed",
      evidence: compared.reasons.join("; ").slice(0, EVIDENCE_MAX),
      fieldKeys: compared.fieldKeys,
    };
  }
  const report = await adapter.fill(session.page, input.plan, input.files, input.questions);
  log.info("form filled", { filled: report.filled.length, failed: report.failed.length });
  if (report.failed.length > 0) {
    return {
      ok: false,
      reason: "fill_failed",
      evidence: report.failed
        .map((f) => `${f.key}: ${f.reason}`)
        .join("; ")
        .slice(0, EVIDENCE_MAX),
      fieldKeys: report.failed.map((f) => f.key),
    };
  }
  return { ok: true };
}

async function downloadDocuments(
  deps: RunDeps,
  packet: ApplicationPacket,
  dir: string,
): Promise<LocalFiles> {
  const files: LocalFiles = { resume: null, coverLetter: null };
  if (packet.documents.resume !== null) {
    files.resume = join(dir, "resume.pdf");
    await deps.transfer.download(packet.documents.resume, files.resume);
  }
  if (packet.documents.coverLetter !== null) {
    files.coverLetter = join(dir, "cover-letter.pdf");
    await deps.transfer.download(packet.documents.coverLetter, files.coverLetter);
  }
  return files;
}

/**
 * Waits after a challenge or a code request (docs/runner.md#challenges): notify, then watch the
 * page until the outcome changes or the time is up, extending the lease meanwhile. While the form
 * asks for an emailed code, each poll also asks the API for one the inbox relayed (M8) and types
 * each new code once; you can still type it yourself. Nothing else is clicked.
 */
export async function waitForHuman(
  deps: RunDeps,
  session: Session,
  adapter: ApplyAdapter,
  packet: ApplicationPacket,
  first: SubmitOutcome,
): Promise<SubmitOutcome> {
  let outcome = first;
  let waited = 0;
  let sinceHeartbeat = 0;
  const tried = new Set<string>();
  while (outcome.kind === "challenge" || outcome.kind === "verification_code") {
    const budget = outcome.kind === "challenge" ? deps.waits.challengeMs : deps.waits.codeMs;
    if (waited === 0) {
      await deps.notify(
        "Job Agent needs you",
        outcome.kind === "challenge"
          ? `Complete the check in the open Chrome window (${packet.companyName} – ${packet.title}).`
          : `Waiting for the emailed security code (${packet.companyName} – ${packet.title}). If the inbox doesn't relay it, type the emailed security code in the open Chrome window.`,
      );
      deps.log.warn("waiting for a human", { jobId: packet.jobId, kind: outcome.kind });
    }
    if (outcome.kind === "verification_code") {
      const relayed = await deps.api.verificationCode(packet.jobId).catch((error: unknown) => {
        deps.log.warn("verification code lookup failed", {
          jobId: packet.jobId,
          error: describe(error),
        });
        return null;
      });
      const code = relayed?.code ?? null;
      if (code !== null && !tried.has(code)) {
        tried.add(code);
        // The code itself is never logged (invariant 5).
        deps.log.info("entering the relayed code", {
          jobId: packet.jobId,
          receivedAt: relayed?.receivedAt ?? null,
        });
        const next = await adapter.enterCode(session.page, code);
        deps.log.info("page after the code", { jobId: packet.jobId, kind: next.kind });
        if (next.kind !== outcome.kind) waited = 0;
        outcome = next;
        continue;
      }
    }
    if (waited >= budget) return outcome;
    await deps.sleep(deps.waits.pollMs);
    waited += deps.waits.pollMs;
    sinceHeartbeat += deps.waits.pollMs;
    if (sinceHeartbeat >= deps.waits.heartbeatMs) {
      sinceHeartbeat = 0;
      const beat = await deps.api.heartbeatApplication(packet.jobId).catch(() => null);
      if (beat?.lease !== "held")
        deps.log.warn("lease not held while waiting", { jobId: packet.jobId });
    }
    const next = await adapter.observe(session.page);
    if (next.kind !== outcome.kind) {
      deps.log.info("page changed while waiting", { jobId: packet.jobId, kind: next.kind });
      waited = 0;
    }
    outcome = next;
  }
  return outcome;
}

/**
 * One claimed application, start to finish (docs/runner.md#run-sequence). Every exit reports a
 * result exactly once, except a lease lost before submit. Any exception becomes `needs_attention`,
 * never a retry (invariant 2); the evidence says whether submit had been clicked.
 */
export async function processPacket(
  deps: RunDeps,
  packet: ApplicationPacket,
): Promise<AttemptResult> {
  return deps.withTempDir(async (dir) => {
    const uploaded: UploadedArtifacts = { beforeSubmit: false, afterSubmit: false, trace: false };
    let session: Session | null = null;
    let clickedSubmit = false;

    const upload = async (which: keyof UploadedArtifacts, file: string, contentType: string) => {
      try {
        await deps.transfer.upload(packet.artifactUploadUrls[which], file, contentType);
        uploaded[which] = true;
      } catch (error) {
        deps.log.warn("artifact upload failed", { which, error: describe(error) });
      }
    };
    const screenshot = async (which: "beforeSubmit" | "afterSubmit") => {
      if (session === null) return;
      const file = join(dir, `${which}.png`);
      try {
        await session.screenshot(file);
        await upload(which, file, "image/png");
      } catch (error) {
        deps.log.warn("screenshot failed", { which, error: describe(error) });
      }
    };
    let traceDone = false;
    /** Stops the trace and uploads it once, before the result, so the attempt records its key. */
    const finishTrace = async () => {
      if (session === null || traceDone) return;
      traceDone = true;
      const trace = join(dir, "trace.zip");
      try {
        await session.stopTrace(trace);
        await upload("trace", trace, "application/zip");
      } catch (error) {
        deps.log.warn("trace failed", { error: describe(error) });
      }
    };
    const report = async (body: ResultBody): Promise<AttemptResult> => {
      await finishTrace();
      const full: RunnerResultRequest = { ...body, artifacts: { ...uploaded } };
      try {
        await deps.api.result(packet.jobId, full);
        deps.log.info("result reported", {
          jobId: packet.jobId,
          outcome: full.outcome,
          reason: full.outcome === "needs_attention" ? full.reason : null,
        });
        return { kind: "reported", body: full };
      } catch (error) {
        deps.log.error("result could not be reported", {
          jobId: packet.jobId,
          error: describe(error),
        });
        return { kind: "report_failed", body: full, error: describe(error) };
      }
    };
    const failure = (
      reason: FailureReason,
      evidence: string,
      fieldKeys: string[] = [],
    ): ResultBody => ({
      outcome: "needs_attention",
      reason,
      fieldKeys,
      evidence: evidence.slice(0, EVIDENCE_MAX),
    });

    try {
      const files = await downloadDocuments(deps, packet, dir);
      session = await deps.openSession();
      await session.startTrace().catch(() => undefined);
      const adapter = deps.adapterFor(packet.applyUrl);
      if (adapter === null) {
        return await report(failure("error", `no adapter drives ${packet.ats} forms`));
      }
      const prepared = await prepareForm(
        session,
        adapter,
        {
          applyUrl: packet.applyUrl,
          plan: packet.plan,
          questions: packet.expectedQuestions,
          files,
        },
        deps.log,
      );
      if (!prepared.ok && prepared.reason === "closed") {
        await screenshot("beforeSubmit");
        return await report({
          outcome: "closed",
          evidence: `the posting is gone (${session.page.url()})`.slice(0, EVIDENCE_MAX),
        });
      }
      await screenshot("beforeSubmit");
      if (!prepared.ok) {
        return await report(failure(prepared.reason, prepared.evidence, prepared.fieldKeys));
      }

      // Safety rule 1: the lease and the kill switch, read fresh, immediately before submit.
      const beat = await deps.api.heartbeatApplication(packet.jobId);
      if (beat.lease !== "held") {
        deps.log.warn("lease lost before submit: nothing clicked", { jobId: packet.jobId });
        return { kind: "aborted", why: "the lease was lost before submit" };
      }
      if (!beat.submissionsEnabled) {
        return await report(
          failure("error", "submissions were switched off before submit; nothing was clicked"),
        );
      }

      clickedSubmit = true;
      const outcome = await waitForHuman(
        deps,
        session,
        adapter,
        packet,
        await adapter.submit(session.page),
      );
      await screenshot("afterSubmit");
      if (outcome.kind === "confirmed") {
        return await report({
          outcome: "submitted",
          evidence: outcome.evidence.slice(0, EVIDENCE_MAX),
        });
      }
      const failed = failureOf(outcome);
      return await report(failure(failed.reason, failed.evidence, failed.fieldKeys));
    } catch (error) {
      deps.log.error("attempt failed", {
        jobId: packet.jobId,
        clickedSubmit,
        error: describe(error),
      });
      await screenshot(clickedSubmit ? "afterSubmit" : "beforeSubmit");
      return await report(
        failure(
          "error",
          `${clickedSubmit ? "after" : "before"} clicking submit: ${describe(error)}`,
        ),
      );
    } finally {
      // An aborted attempt reports nothing, so its trace is finished here.
      await finishTrace();
      if (session !== null) await session.close().catch(() => undefined);
    }
  });
}

export interface RunSummary {
  heartbeat: Awaited<ReturnType<RunnerApi["heartbeat"]>>;
  attempts: { jobId: string; result: AttemptResult }[];
  /** Why claiming stopped: the API's outcome, or "max" when the limit was reached. */
  stoppedBecause: string;
}

/** `ja-runner run`: a heartbeat, then claim and process until nothing is claimable or `max` is reached. */
export async function runOnce(deps: RunDeps, max: number): Promise<RunSummary> {
  const heartbeat = await deps.api.heartbeat(deps.runnerVersion);
  const attempts: RunSummary["attempts"] = [];
  let stoppedBecause = "max";
  while (attempts.length < max) {
    const claim = await deps.api.claim({ ats: ["greenhouse"], runnerVersion: deps.runnerVersion });
    if (claim.outcome !== "claimed" || claim.packet === null) {
      stoppedBecause = claim.outcome;
      break;
    }
    deps.log.info("claimed", { jobId: claim.packet.jobId, revision: claim.packet.revision });
    const result = await processPacket(deps, claim.packet);
    attempts.push({ jobId: claim.packet.jobId, result });
    if (result.kind === "report_failed") {
      stoppedBecause = "the API is unreachable";
      break;
    }
  }
  return { heartbeat, attempts, stoppedBecause };
}
