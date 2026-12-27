import { describe, expect, it } from "vitest";
import { AtsHttpError, DEFAULT_USER_AGENT, backoffMs, fetchJson } from "./http.ts";

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | "throw";

/** A fetch that answers each call from a script and records what it was asked. */
function scripted(replies: Reply[]) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const sleeps: number[] = [];
  const fetchImpl = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: typeof url === "string" ? url : url instanceof URL ? url.href : url.url,
      init,
    });
    const reply = replies.shift() ?? "throw";
    if (reply === "throw") return Promise.reject(new TypeError("fetch failed"));
    return Promise.resolve(
      new Response(JSON.stringify(reply.body ?? {}), {
        status: reply.status,
        headers: reply.headers,
      }),
    );
  }) as typeof fetch;
  const deps = {
    fetch: fetchImpl,
    sleep: (ms: number) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    random: () => 0,
  };
  return { deps, calls, sleeps };
}

describe("fetchJson", () => {
  it("sends a generic user agent and returns the parsed body", async () => {
    const { deps, calls } = scripted([{ status: 200, body: { jobs: [] } }]);
    await expect(fetchJson("https://x.test/a", deps)).resolves.toEqual({ jobs: [] });
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers["user-agent"]).toBe(DEFAULT_USER_AGENT);
    expect(headers["user-agent"]).not.toMatch(/@/);
  });

  it("retries 429 and 5xx with backoff, honouring Retry-After", async () => {
    const { deps, calls, sleeps } = scripted([
      { status: 503 },
      { status: 429, headers: { "retry-after": "2" } },
      { status: 200, body: { ok: true } },
    ]);
    await expect(fetchJson("https://x.test/a", deps)).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([500, 2000]);
  });

  it("gives up after three retries with a typed error", async () => {
    const { deps, calls } = scripted([
      { status: 500 },
      { status: 502 },
      { status: 503 },
      { status: 504 },
    ]);
    const error = await fetchJson("https://x.test/a", deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AtsHttpError);
    expect((error as AtsHttpError).kind).toBe("http");
    expect((error as AtsHttpError).status).toBe(504);
    expect((error as AtsHttpError).attempts).toBe(4);
    expect(calls).toHaveLength(4);
  });

  it("never retries a 404 and reports it as not_found", async () => {
    const { deps, calls } = scripted([{ status: 404 }]);
    const error = await fetchJson("https://x.test/a", deps).catch((e: unknown) => e);
    expect((error as AtsHttpError).kind).toBe("not_found");
    expect(calls).toHaveLength(1);
  });

  it("never retries other 4xx", async () => {
    const { deps, calls } = scripted([{ status: 403 }]);
    const error = await fetchJson("https://x.test/a", deps).catch((e: unknown) => e);
    expect((error as AtsHttpError).kind).toBe("http");
    expect((error as AtsHttpError).status).toBe(403);
    expect(calls).toHaveLength(1);
  });

  it("retries network failures and classifies them", async () => {
    const { deps, calls } = scripted(["throw", "throw", "throw", "throw"]);
    const error = await fetchJson("https://x.test/a", deps).catch((e: unknown) => e);
    expect((error as AtsHttpError).kind).toBe("network");
    expect(calls).toHaveLength(4);
  });

  it("passes an abort signal so a slow server can't hang the run", async () => {
    const { deps, calls } = scripted([{ status: 200, body: 1 }]);
    await fetchJson("https://x.test/a", { ...deps, timeoutMs: 1 });
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("backoffMs", () => {
  it("grows exponentially with jitter and caps at 30 s", () => {
    expect(
      backoffMs(
        0,
        null,
        () => 0,
        () => 0,
      ),
    ).toBe(500);
    expect(
      backoffMs(
        1,
        null,
        () => 0.5,
        () => 0,
      ),
    ).toBe(1500);
    expect(
      backoffMs(
        10,
        null,
        () => 1,
        () => 0,
      ),
    ).toBe(30_000);
  });

  it("uses Retry-After seconds or an HTTP date", () => {
    const now = Date.parse("2026-12-15T12:00:00Z");
    expect(
      backoffMs(
        0,
        "3",
        () => 0,
        () => now,
      ),
    ).toBe(3000);
    expect(
      backoffMs(
        0,
        "Tue, 15 Dec 2026 12:00:05 GMT",
        () => 0,
        () => now,
      ),
    ).toBe(5000);
    expect(
      backoffMs(
        0,
        "garbage",
        () => 0,
        () => now,
      ),
    ).toBe(500);
  });
});
