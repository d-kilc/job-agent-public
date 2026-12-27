import {
  ApiError,
  ClaimResponse,
  HeartbeatResponse,
  RunnerResultResponse,
  RunnerStatusResponse,
  VerificationCodeResponse,
  type ClaimRequest,
  type RunnerResultRequest,
} from "@job-agent/core";
import type { ZodType } from "zod";

/** The runner's side of docs/runner.md#api: six calls, all under `/api/runner`. */
export interface RunnerApi {
  heartbeat(runnerVersion: string): Promise<RunnerStatusResponse>;
  status(): Promise<RunnerStatusResponse>;
  claim(body: ClaimRequest): Promise<ClaimResponse>;
  heartbeatApplication(jobId: string): Promise<HeartbeatResponse>;
  result(jobId: string, body: RunnerResultRequest): Promise<RunnerResultResponse>;
  /** An emailed code for the attempt in progress, relayed by the inbox (M8). */
  verificationCode(jobId: string): Promise<VerificationCodeResponse>;
}

export class RunnerApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "RunnerApiError";
    this.status = status;
    this.code = code;
  }
}

export interface RunnerApiOptions {
  /** The web app's origin, e.g. https://d123.cloudfront.net (the API is mounted at /api). */
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
}

export function createRunnerApi(options: RunnerApiOptions): RunnerApi {
  const fetchImpl = options.fetch ?? fetch;
  const base = `${options.baseUrl.replace(/\/$/, "")}/api/runner`;

  async function call<T>(
    method: "GET" | "POST",
    path: string,
    schema: ZodType<T>,
    body?: unknown,
  ): Promise<T> {
    const response = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${options.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json: unknown;
    try {
      json = text === "" ? null : JSON.parse(text);
    } catch {
      json = null;
    }
    if (!response.ok) {
      const error = ApiError.safeParse(json);
      throw error.success
        ? new RunnerApiError(response.status, error.data.error.code, error.data.error.message)
        : new RunnerApiError(
            response.status,
            "unknown",
            response.status === 401
              ? "the API refused the runner token: run `ja-runner login`"
              : `HTTP ${String(response.status)} from ${path}`,
          );
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new RunnerApiError(response.status, "unknown", `unexpected response from ${path}`);
    }
    return parsed.data;
  }

  const id = (jobId: string) => encodeURIComponent(jobId);
  return {
    heartbeat: (runnerVersion) =>
      call("POST", "/heartbeat", RunnerStatusResponse, { runnerVersion }),
    status: () => call("GET", "/status", RunnerStatusResponse),
    claim: (body) => call("POST", "/claim", ClaimResponse, body),
    heartbeatApplication: (jobId) => call("POST", `/${id(jobId)}/heartbeat`, HeartbeatResponse, {}),
    result: (jobId, body) => call("POST", `/${id(jobId)}/result`, RunnerResultResponse, body),
    verificationCode: (jobId) =>
      call("GET", `/${id(jobId)}/verification-code`, VerificationCodeResponse),
  };
}
