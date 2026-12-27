import type { ApiError, ApiErrorCode } from "@job-agent/core";

const STATUS_BY_CODE: Record<ApiErrorCode, 400 | 401 | 403 | 404 | 409 | 500> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  internal: 500,
};

/** An expected failure that becomes a `{ error: { code, message } }` response. */
export class ApiHttpError extends Error {
  readonly code: ApiErrorCode;
  readonly status: (typeof STATUS_BY_CODE)[ApiErrorCode];

  constructor(code: ApiErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ApiHttpError";
    this.code = code;
    this.status = STATUS_BY_CODE[code];
  }

  body(): ApiError {
    return { error: { code: this.code, message: this.message } };
  }
}

export const notFound = (what: string) => new ApiHttpError("not_found", `${what} not found`);
export const badRequest = (message: string) => new ApiHttpError("bad_request", message);
export const conflict = (message: string) => new ApiHttpError("conflict", message);
export const unauthorized = () => new ApiHttpError("unauthorized", "sign in required");
