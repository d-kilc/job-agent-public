import {
  AnswerQuestionResponse,
  ApiError,
  ApplicationCountsResponse,
  ApplicationDetail,
  ApplicationResponse,
  ApplicationsResponse,
  ArtifactUrlResponse,
  FlagsResponse,
  InboxEventResponse,
  InboxResponse,
  JobsResponse,
  PreferencesResponse,
  ProfileResponse,
  QuestionsResponse,
  RevisionResponse,
  Settings,
  type AnswerQuestionRequest,
  type AnswersPutRequest,
  type ApiErrorCode,
  type AppliedByHandRequest,
  type ApplicationsQuery,
  type ApproveRequest,
  type CoverLetterPutRequest,
  type FlagsPatch,
  type InboxLinkRequest,
  type InboxQuery,
  type JobsQuery,
  type ManualStatusRequest,
  type OpenQuestionStatus,
  type PreferencesPutRequest,
  type RegenerateRequest,
  type SkipRequest,
} from "@job-agent/core";
import type { ZodType } from "zod";

/** Everything the pages need from the API. Tests inject a fake; production uses `createApiClient`. */
export interface ApiClient {
  listJobs(query: JobsQuery): Promise<JobsResponse>;
  promoteJob(jobId: string): Promise<ApplicationResponse>;
  listApplications(query: ApplicationsQuery): Promise<ApplicationsResponse>;
  applicationCounts(): Promise<ApplicationCountsResponse>;
  getApplication(jobId: string): Promise<ApplicationDetail>;
  skipApplication(jobId: string, body: SkipRequest): Promise<ApplicationResponse>;
  setStatus(jobId: string, body: ManualStatusRequest): Promise<ApplicationResponse>;
  approve(jobId: string, body: ApproveRequest): Promise<ApplicationResponse>;
  /** Assisted mode: approve and record a submission you made by hand, in one step. */
  appliedByHand(jobId: string, body: AppliedByHandRequest): Promise<ApplicationResponse>;
  regenerate(jobId: string, body: RegenerateRequest): Promise<ApplicationResponse>;
  putCoverLetter(
    jobId: string,
    body: CoverLetterPutRequest,
  ): Promise<RevisionResponse & ApplicationResponse>;
  putAnswers(
    jobId: string,
    body: AnswersPutRequest,
  ): Promise<RevisionResponse & ApplicationResponse>;
  getRevision(jobId: string, rev: number): Promise<RevisionResponse>;
  getProfile(): Promise<ProfileResponse>;
  listQuestions(status: OpenQuestionStatus): Promise<QuestionsResponse>;
  answerQuestion(id: string, body: AnswerQuestionRequest): Promise<AnswerQuestionResponse>;
  /** `attachment` URLs save the file under its readable name; `inline` ones open it. */
  artifactUrl(key: string, disposition?: "inline" | "attachment"): Promise<ArtifactUrlResponse>;
  getSettings(): Promise<Settings>;
  patchFlags(patch: FlagsPatch): Promise<FlagsResponse>;
  getPreferences(): Promise<PreferencesResponse>;
  putPreferences(body: PreferencesPutRequest): Promise<PreferencesResponse>;
  listInbox(state: InboxQuery["state"]): Promise<InboxResponse>;
  linkEmail(id: string, body: InboxLinkRequest): Promise<InboxEventResponse>;
  dismissEmail(id: string): Promise<InboxEventResponse>;
}

/** A non-2xx response. `code` is the API's error code when the body carried one. */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode | "unknown";

  constructor(status: number, code: ApiErrorCode | "unknown", message: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

export interface ApiClientOptions {
  /** Where the API is mounted, e.g. "/api". */
  baseUrl: string;
  /** The current access token, or null when signed out. */
  getToken: () => Promise<string | null> | string | null;
  fetch?: typeof fetch;
}

type Query = Record<string, string | number | undefined>;

const RevisionWithApplication = RevisionResponse.extend(ApplicationResponse.shape);

function withQuery(path: string, query: Query): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const encoded = params.toString();
  return encoded === "" ? path : `${path}?${encoded}`;
}

function parseJson(text: string): unknown {
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const fetchImpl = options.fetch ?? fetch;
  const base = options.baseUrl.replace(/\/$/, "");

  async function request<T>(
    method: "GET" | "POST" | "PUT",
    path: string,
    schema: ZodType<T>,
    body?: unknown,
  ): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    const token = await options.getToken();
    if (token !== null) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetchImpl(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = parseJson(await response.text());
    if (!response.ok) {
      const error = ApiError.safeParse(json);
      throw error.success
        ? new ApiRequestError(response.status, error.data.error.code, error.data.error.message)
        : new ApiRequestError(response.status, "unknown", `HTTP ${String(response.status)}`);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new ApiRequestError(response.status, "unknown", `Unexpected response from ${path}`);
    }
    return parsed.data;
  }

  const id = (jobId: string) => encodeURIComponent(jobId);

  return {
    listJobs: (query) => request("GET", withQuery("/jobs", query), JobsResponse),
    promoteJob: (jobId) => request("POST", `/jobs/${id(jobId)}/promote`, ApplicationResponse),
    listApplications: (query) =>
      request("GET", withQuery("/applications", query), ApplicationsResponse),
    applicationCounts: () => request("GET", "/applications/counts", ApplicationCountsResponse),
    getApplication: (jobId) => request("GET", `/applications/${id(jobId)}`, ApplicationDetail),
    skipApplication: (jobId, body) =>
      request("POST", `/applications/${id(jobId)}/skip`, ApplicationResponse, body),
    setStatus: (jobId, body) =>
      request("POST", `/applications/${id(jobId)}/status`, ApplicationResponse, body),
    approve: (jobId, body) =>
      request("POST", `/applications/${id(jobId)}/approve`, ApplicationResponse, body),
    appliedByHand: (jobId, body) =>
      request("POST", `/applications/${id(jobId)}/applied-by-hand`, ApplicationResponse, body),
    regenerate: (jobId, body) =>
      request("POST", `/applications/${id(jobId)}/regenerate`, ApplicationResponse, body),
    putCoverLetter: (jobId, body) =>
      request("PUT", `/applications/${id(jobId)}/cover-letter`, RevisionWithApplication, body),
    putAnswers: (jobId, body) =>
      request("PUT", `/applications/${id(jobId)}/answers`, RevisionWithApplication, body),
    getRevision: (jobId, rev) =>
      request("GET", `/applications/${id(jobId)}/revisions/${String(rev)}`, RevisionResponse),
    getProfile: () => request("GET", "/profile", ProfileResponse),
    listQuestions: (status) =>
      request("GET", withQuery("/questions", { status }), QuestionsResponse),
    answerQuestion: (questionId, body) =>
      request("POST", `/questions/${id(questionId)}/answer`, AnswerQuestionResponse, body),
    artifactUrl: (key, disposition = "inline") =>
      request("GET", withQuery("/artifacts/url", { key, disposition }), ArtifactUrlResponse),
    getSettings: () => request("GET", "/settings", Settings),
    patchFlags: (patch) => request("PUT", "/settings/flags", FlagsResponse, patch),
    getPreferences: () => request("GET", "/settings/preferences", PreferencesResponse),
    putPreferences: (body) => request("PUT", "/settings/preferences", PreferencesResponse, body),
    listInbox: (state) => request("GET", withQuery("/inbox", { state }), InboxResponse),
    linkEmail: (emailId, body) =>
      request("POST", `/inbox/${id(emailId)}/link`, InboxEventResponse, body),
    dismissEmail: (emailId) =>
      request("POST", `/inbox/${id(emailId)}/dismiss`, InboxEventResponse, {}),
  };
}
