import {
  ARTIFACT_URL_TTL_SECONDS,
  AnswerQuestionRequest,
  AnswersPutRequest,
  ApplicationsQuery,
  AppliedByHandRequest,
  ApproveRequest,
  ArtifactUrlQuery,
  ClaimRequest,
  CoverLetterPutRequest,
  FlagsPatch,
  InboxLinkRequest,
  InboxQuery,
  JobsQuery,
  ManualStatusRequest,
  PreferencesPutRequest,
  QuestionsQuery,
  RegenerateRequest,
  RunnerHeartbeatRequest,
  RunnerResultRequest,
  SkipRequest,
  type AnswerQuestionResponse,
  type ApiError,
  type ApplicationResponse,
  type ArtifactUrlResponse,
  type ClaimResponse,
  type FlagsResponse,
  type HeartbeatResponse,
  type InboxEventResponse,
  type InboxResponse,
  type JobId,
  type ProfileResponse,
  type QuestionsResponse,
  type RevisionResponse,
  type RunnerResultResponse,
  type RunnerStatusResponse,
  type VerificationCodeResponse,
} from "@job-agent/core";
import {
  AnswerBankConflictError,
  answerOpenQuestion,
  appliedByHand,
  approveApplication,
  claimApplication,
  dismissEmail,
  editAnswers,
  editCoverLetter,
  heartbeatApplication,
  linkEmail,
  promoteJob,
  recordResult,
  regenerateApplication,
  runnerHeartbeat,
  runnerStatus,
  setManualStatus,
  skipApplication,
  verificationCodeFor,
  type ArtifactSigner,
  type InboxUserResult,
  type ReviewActionResult,
  type ReviewDeps,
  type RunnerDeps,
  type UserActionResult,
} from "@job-agent/pipeline";
import type { ConfigLoader, Store } from "@job-agent/store";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { requireAuth, type AppEnv } from "./auth.ts";
import { ApiHttpError, badRequest, conflict, notFound } from "./errors.ts";
import { applicationDetail, countApplications, listApplications, listJobs } from "./jobs.ts";
import { contentDisposition } from "./downloads.ts";
import { buildSettings, patchFlags, readPreferences, writePreferences } from "./settings.ts";
import { jobIdParam, jsonBody, parseWith } from "./validate.ts";

/** Where CloudFront mounts the API (docs/frontend-and-api.md#hosting); API Gateway sees the same path. */
export const API_BASE_PATH = "/api";
/** The runner's routes: authorised by the runner-token authorizer, not the owner's JWT. */
export const RUNNER_PATH_PREFIX = `${API_BASE_PATH}/runner/`;

export interface ApiLogger {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

export interface ApiDeps {
  store: Store;
  /** Presigned GET URLs for the web app and the runner's documents, PUT URLs for its evidence. */
  sign: ArtifactSigner;
  /** The profile and answer bank from the bucket (cached briefly), for edits and re-answers. */
  config: ConfigLoader;
  /** Sends a job to the tailor queue (promote, regenerate). */
  enqueueTailor: (jobId: JobId) => Promise<void>;
  /** Re-renders an edited cover letter; null when no Typst is available (the PDF is dropped). */
  renderCoverLetter: ReviewDeps["renderCoverLetter"];
  now: () => Date;
  log: ApiLogger;
}

function fromAction(result: UserActionResult): ApplicationResponse {
  switch (result.outcome) {
    case "ok":
      return { application: result.application };
    case "not_found":
      throw notFound("application");
    case "invalid":
      throw conflict(`cannot go from ${result.from} to ${result.to}`);
    case "conflict":
      throw conflict("the application changed; reload and try again");
  }
}

const BLOCKED_MESSAGES: Record<string, string> = {
  no_revision: "nothing has been generated for this application yet",
  not_latest_revision: "a newer revision exists; reload and review it",
  open_questions: "answer the open questions first",
  attempt_may_have_submitted:
    "the last runner attempt may have sent the form: check the employer's site and your email, then confirm it was not sent",
};

/** Review actions answer 409 when a rule refuses; the reason tells the UI what to show. */
function fromReview<T extends object>(result: ReviewActionResult<T>): T {
  switch (result.outcome) {
    case "ok": {
      const { outcome: _outcome, ...rest } = result;
      return rest as T;
    }
    case "not_found":
      throw notFound("application");
    case "invalid":
      throw conflict(`cannot go from ${result.from} to ${result.to}`);
    case "conflict":
      throw conflict("the application changed; reload and try again");
    case "blocked":
      throw conflict(BLOCKED_MESSAGES[result.reason] ?? `refused: ${result.reason}`);
  }
}

/**
 * The HTTP API (docs/frontend-and-api.md#endpoints). Every route needs the gateway's verified JWT
 * claims; every status change goes through `transition()` with a conditional write and answers
 * 409 when the application moved on. Logs carry ids and statuses, never bodies.
 */
export function createApp(deps: ApiDeps): Hono<AppEnv> {
  const root = new Hono<AppEnv>();
  const app = new Hono<AppEnv>();

  const onError: Parameters<Hono<AppEnv>["onError"]>[0] = (error, c) => {
    if (error instanceof ApiHttpError) return c.json<ApiError>(error.body(), error.status);
    if (error instanceof HTTPException) {
      const body: ApiError = {
        error: { code: error.status === 404 ? "not_found" : "bad_request", message: error.message },
      };
      return c.json(body, error.status);
    }
    deps.log.error("unhandled error", {
      method: c.req.method,
      path: c.req.path,
      kind: error.name,
      error: error.message,
    });
    const body: ApiError = { error: { code: "internal", message: "internal error" } };
    return c.json(body, 500);
  };
  const notFound404: Parameters<Hono<AppEnv>["notFound"]>[0] = (c) => {
    const body: ApiError = { error: { code: "not_found", message: "no such route" } };
    return c.json(body, 404);
  };
  // On both: the sub-app answers under /api, the root answers for anything else.
  root.onError(onError);
  root.notFound(notFound404);
  app.onError(onError);
  app.notFound(notFound404);

  const review: ReviewDeps = {
    store: deps.store,
    now: deps.now,
    enqueueTailor: deps.enqueueTailor,
    renderCoverLetter: deps.renderCoverLetter,
    loadProfile: async () => (await deps.config.load("profile")).value,
  };

  app.use("*", requireAuth(RUNNER_PATH_PREFIX));
  app.use("*", async (c, next) => {
    const started = deps.now().getTime();
    await next();
    deps.log.info("request", {
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: deps.now().getTime() - started,
    });
  });

  // ---- Jobs ----
  app.get("/jobs", async (c) => {
    const query = parseWith(JobsQuery, c.req.query(), "query");
    return c.json(await listJobs(deps.store, query));
  });

  app.post("/jobs/:jobId/promote", async (c) => {
    const result = await promoteJob(deps, jobIdParam(c));
    return c.json(fromAction(result));
  });

  // ---- Applications ----
  app.get("/applications", async (c) => {
    const query = parseWith(ApplicationsQuery, c.req.query(), "query");
    return c.json(await listApplications(deps.store, query));
  });

  app.get("/applications/counts", async (c) => c.json(await countApplications(deps.store)));

  app.get("/applications/:jobId", async (c) => {
    const detail = await applicationDetail(deps.store, jobIdParam(c));
    if (detail === null) throw notFound("application");
    return c.json(detail);
  });

  app.post("/applications/:jobId/skip", async (c) => {
    const body = parseWith(SkipRequest, await jsonBody(c), "body");
    return c.json(fromAction(await skipApplication(deps, jobIdParam(c), body.reason)));
  });

  app.post("/applications/:jobId/status", async (c) => {
    const body = parseWith(ManualStatusRequest, await jsonBody(c), "body");
    return c.json(fromAction(await setManualStatus(deps, jobIdParam(c), body.to, body.reason)));
  });

  // ---- Review (docs/pipeline.md#5-review) ----
  app.post("/applications/:jobId/approve", async (c) => {
    const body = parseWith(ApproveRequest, await jsonBody(c), "body");
    const jobId = jobIdParam(c);
    const result = fromReview(
      await approveApplication(review, jobId, body.revision, body.confirmNotSubmitted),
    );
    deps.log.info("approved", { jobId, revision: body.revision });
    return c.json<ApplicationResponse>(result);
  });

  /** Assisted mode: you applied from the packet by hand (one write: approve + submitted, D-029). */
  app.post("/applications/:jobId/applied-by-hand", async (c) => {
    const body = parseWith(AppliedByHandRequest, await jsonBody(c), "body");
    const jobId = jobIdParam(c);
    const result = fromReview(await appliedByHand(deps, jobId, body.revision));
    deps.log.info("applied by hand", { jobId, revision: body.revision });
    return c.json<ApplicationResponse>(result);
  });

  app.post("/applications/:jobId/regenerate", async (c) => {
    const body = parseWith(RegenerateRequest, await jsonBody(c), "body");
    const result = fromReview(await regenerateApplication(review, jobIdParam(c), body.feedback));
    return c.json<ApplicationResponse>(result);
  });

  app.put("/applications/:jobId/cover-letter", async (c) => {
    const body = parseWith(CoverLetterPutRequest, await jsonBody(c), "body");
    const result = fromReview(await editCoverLetter(review, jobIdParam(c), body.text));
    return c.json<RevisionResponse & ApplicationResponse>(result);
  });

  app.put("/applications/:jobId/answers", async (c) => {
    const body = parseWith(AnswersPutRequest, await jsonBody(c), "body");
    const result = await editAnswers(review, jobIdParam(c), body.answers);
    if (result.outcome === "invalid_answers") {
      throw badRequest(
        `invalid answers: ${result.problems.map((p) => `${p.key}: ${p.problem}`).join("; ")}`,
      );
    }
    return c.json<RevisionResponse & ApplicationResponse>(fromReview(result));
  });

  app.get("/applications/:jobId/revisions/:rev", async (c) => {
    const rev = Number(c.req.param("rev"));
    if (!Number.isInteger(rev) || rev < 1) throw badRequest("invalid revision number");
    const revision = await deps.store.revisions.get(jobIdParam(c), rev);
    if (revision === null) throw notFound("revision");
    return c.json<RevisionResponse>({ revision });
  });

  app.get("/profile", async (c) => {
    const { value } = await deps.config.load("profile");
    return c.json<ProfileResponse>({ profile: value });
  });

  // ---- Open questions ----
  app.get("/questions", async (c) => {
    const query = parseWith(QuestionsQuery, c.req.query(), "query");
    const items = await deps.store.openQuestions.listByStatus(query.status);
    return c.json<QuestionsResponse>({ items });
  });

  app.post("/questions/:id/answer", async (c) => {
    const body = parseWith(AnswerQuestionRequest, await jsonBody(c), "body");
    const id = c.req.param("id");
    let result;
    try {
      result = await answerOpenQuestion(review, id, body.answer);
    } catch (error) {
      if (error instanceof AnswerBankConflictError) throw conflict(error.message);
      throw error;
    }
    switch (result.outcome) {
      case "not_found":
        throw notFound("question");
      case "already_answered":
        throw conflict("this question was already answered");
      case "no_bank":
        throw conflict("config/answers.yaml is not in the bucket: run `ja config push` first");
      case "ok": {
        deps.log.info("question answered", {
          questionId: id,
          answerId: result.answer.id,
          reanswered: result.reansweredJobIds.length,
        });
        const response: AnswerQuestionResponse = {
          question: result.question,
          answer: result.answer,
          reansweredJobIds: result.reansweredJobIds,
        };
        return c.json(response);
      }
    }
  });

  // ---- Inbox (docs/email.md): unmatched emails; linking never changes a status ----
  const fromInbox = (result: InboxUserResult): InboxEventResponse => {
    switch (result.outcome) {
      case "ok":
        return { event: result.event };
      case "not_found":
        throw notFound("email");
      case "no_application":
        throw notFound("application");
      case "conflict":
        throw conflict("the email was already linked or dismissed; reload");
    }
  };

  app.get("/inbox", async (c) => {
    const query = parseWith(InboxQuery, c.req.query(), "query");
    return c.json<InboxResponse>({ items: await deps.store.inbox.list(query.state) });
  });

  app.post("/inbox/:id/link", async (c) => {
    const body = parseWith(InboxLinkRequest, await jsonBody(c), "body");
    const id = c.req.param("id");
    const response = fromInbox(await linkEmail(deps, id, body.jobId));
    deps.log.info("email linked", { messageId: id, jobId: body.jobId });
    return c.json(response);
  });

  app.post("/inbox/:id/dismiss", async (c) => {
    const id = c.req.param("id");
    const response = fromInbox(await dismissEmail(deps, id));
    deps.log.info("email dismissed", { messageId: id });
    return c.json(response);
  });

  // ---- Artifacts ----
  app.get("/artifacts/url", async (c) => {
    const { key, disposition } = parseWith(ArtifactUrlQuery, c.req.query(), "query");
    const url = await deps.sign.getUrl(
      key,
      ARTIFACT_URL_TTL_SECONDS,
      await contentDisposition(deps, key, disposition),
    );
    const expiresAt = new Date(deps.now().getTime() + ARTIFACT_URL_TTL_SECONDS * 1000);
    const body: ArtifactUrlResponse = { url, expiresAt: expiresAt.toISOString() };
    return c.json(body);
  });

  // ---- Settings ----
  app.get("/settings", async (c) => c.json(await buildSettings(deps.store, deps.now())));

  app.put("/settings/flags", async (c) => {
    const patch = parseWith(FlagsPatch, await jsonBody(c), "body");
    const flags = await patchFlags(deps.store, patch, deps.now());
    deps.log.info("flags changed", { ...patch });
    const body: FlagsResponse = { flags };
    return c.json(body);
  });

  app.get("/settings/preferences", async (c) => c.json(await readPreferences(deps.store.objects)));

  app.put("/settings/preferences", async (c) => {
    const body = parseWith(PreferencesPutRequest, await jsonBody(c), "body");
    return c.json(await writePreferences(deps.store.objects, body));
  });

  // ---- Runner (docs/runner.md#api): authorised by the runner token, never by the owner's JWT ----
  const runner: RunnerDeps = {
    store: deps.store,
    config: deps.config,
    sign: deps.sign,
    now: deps.now,
    log: deps.log,
  };

  app.post("/runner/claim", async (c) => {
    const body = parseWith(ClaimRequest, await jsonBody(c), "body");
    const result = await claimApplication(runner, body, c.get("runnerId"));
    const response: ClaimResponse =
      result.outcome === "claimed"
        ? { outcome: "claimed", packet: result.packet }
        : { outcome: result.outcome, packet: null };
    deps.log.info("runner claim", {
      runnerId: c.get("runnerId"),
      outcome: result.outcome,
      jobId: result.outcome === "claimed" ? result.packet.jobId : null,
    });
    return c.json(response);
  });

  app.post("/runner/heartbeat", async (c) => {
    const body = parseWith(RunnerHeartbeatRequest, await jsonBody(c), "body");
    await runnerHeartbeat(runner, body.runnerVersion);
    return c.json<RunnerStatusResponse>(await runnerStatus(runner));
  });

  app.get("/runner/status", async (c) => c.json<RunnerStatusResponse>(await runnerStatus(runner)));

  app.post("/runner/:jobId/heartbeat", async (c) => {
    const response = await heartbeatApplication(runner, jobIdParam(c), c.get("runnerId"));
    return c.json<HeartbeatResponse>(response);
  });

  /** An emailed code for the attempt in progress (docs/runner.md#challenges); never logged. */
  app.get("/runner/:jobId/verification-code", async (c) => {
    const jobId = jobIdParam(c);
    const response = await verificationCodeFor(deps, jobId, c.get("runnerId"));
    deps.log.info("verification code polled", {
      jobId,
      lease: response.lease,
      found: response.code !== null,
    });
    return c.json<VerificationCodeResponse>(response);
  });

  app.post("/runner/:jobId/result", async (c) => {
    const body = parseWith(RunnerResultRequest, await jsonBody(c), "body");
    const jobId = jobIdParam(c);
    const result = await recordResult(runner, jobId, c.get("runnerId"), body);
    switch (result.outcome) {
      case "ok": {
        deps.log.info("runner result", {
          jobId,
          outcome: body.outcome,
          reason: body.outcome === "needs_attention" ? body.reason : null,
          status: result.application.status,
        });
        const response: RunnerResultResponse = {
          application: result.application,
          attempt: result.attempt,
        };
        return c.json(response);
      }
      case "not_found":
        throw notFound("application");
      case "not_leased":
        throw conflict(`this runner does not hold the lease (status ${result.status})`);
      case "conflict":
        throw conflict("the attempt already has a result");
    }
  });

  root.route(API_BASE_PATH, app);
  return root;
}
