/**
 * Fetching JSON from public ATS APIs: injected `fetch`, a 15 s timeout, retries with exponential
 * backoff and jitter on 429/5xx (honouring Retry-After), no retry on other 4xx, and a generic
 * User-Agent that never carries personal details (docs/ats.md#discovery-apis).
 */

export const DEFAULT_USER_AGENT = "job-agent/0.x (personal job search)";
export const DEFAULT_TIMEOUT_MS = 15_000;
export const MAX_RETRIES = 3;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 30_000;

export interface HttpDeps {
  fetch: typeof fetch;
  /** Waits before a retry. Injected so tests don't sleep. */
  sleep?: (ms: number) => Promise<void>;
  /** Random source for jitter, in [0, 1). Injected for deterministic tests. */
  random?: () => number;
  timeoutMs?: number;
  userAgent?: string;
}

export type HttpFailureKind = "not_found" | "http" | "network";

/** A request that failed for good: after retries, or on a status that is never retried. */
export class AtsHttpError extends Error {
  readonly kind: HttpFailureKind;
  readonly status: number | undefined;
  readonly url: string;
  readonly attempts: number;

  constructor(kind: HttpFailureKind, url: string, attempts: number, status?: number) {
    const where = status === undefined ? "network failure" : `HTTP ${status}`;
    super(`${where} for ${url} after ${attempts} attempt${attempts === 1 ? "" : "s"}`);
    this.name = "AtsHttpError";
    this.kind = kind;
    this.status = status;
    this.url = url;
    this.attempts = attempts;
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

/** Milliseconds to wait before the next attempt, from Retry-After when present. */
export function backoffMs(
  attempt: number,
  retryAfter: string | null,
  random: () => number,
  now: () => number,
): number {
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_BACKOFF_MS);
    const at = Date.parse(retryAfter);
    if (!Number.isNaN(at)) return Math.min(Math.max(at - now(), 0), MAX_BACKOFF_MS);
  }
  const exponential = BASE_BACKOFF_MS * 2 ** attempt;
  return Math.min(exponential + random() * exponential, MAX_BACKOFF_MS);
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * GETs a URL and parses the body as JSON. Resolves with `unknown`; callers validate with zod.
 * Throws `AtsHttpError` when the request fails for good.
 */
export async function fetchJson(url: string, deps: HttpDeps): Promise<unknown> {
  const sleep = deps.sleep ?? defaultSleep;
  const random = deps.random ?? Math.random;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const headers = {
    accept: "application/json",
    "user-agent": deps.userAgent ?? DEFAULT_USER_AGENT,
  };

  for (let attempt = 0; ; attempt++) {
    const attempts = attempt + 1;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    let response: Response;
    try {
      response = await deps.fetch(url, { headers, signal: controller.signal, redirect: "follow" });
    } catch {
      clearTimeout(timer);
      if (attempt >= MAX_RETRIES) throw new AtsHttpError("network", url, attempts);
      await sleep(backoffMs(attempt, null, random, Date.now));
      continue;
    }

    try {
      if (response.ok) return await response.json();
    } catch {
      // A body that isn't JSON (or was cut off) counts as a network failure.
      clearTimeout(timer);
      if (attempt >= MAX_RETRIES) throw new AtsHttpError("network", url, attempts);
      await sleep(backoffMs(attempt, null, random, Date.now));
      continue;
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 404) throw new AtsHttpError("not_found", url, attempts, 404);
    if (!isRetryableStatus(response.status) || attempt >= MAX_RETRIES) {
      throw new AtsHttpError("http", url, attempts, response.status);
    }
    await sleep(backoffMs(attempt, response.headers.get("retry-after"), random, Date.now));
  }
}
