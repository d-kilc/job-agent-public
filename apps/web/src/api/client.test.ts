import { describe, expect, it } from "vitest";
import { ApiRequestError, createApiClient } from "./client.ts";

function fakeFetch(responses: { status: number; body: unknown }[]) {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetchImpl: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push({ url, init: init ?? {} });
    const next = responses.shift() ?? { status: 500, body: null };
    return Promise.resolve(
      new Response(next.body === null ? "" : JSON.stringify(next.body), {
        status: next.status,
        headers: { "content-type": "application/json" },
      }),
    );
  };
  return { fetchImpl, requests };
}

describe("api client", () => {
  it("sends the bearer token, encodes queries and parses the response", async () => {
    const { fetchImpl, requests } = fakeFetch([
      { status: 200, body: { items: [], nextCursor: null } },
    ]);
    const api = createApiClient({ baseUrl: "/api/", getToken: () => "tok", fetch: fetchImpl });
    const result = await api.listJobs({ status: "scored", limit: 10, company: "a b" });
    expect(result).toEqual({ items: [], nextCursor: null });
    expect(requests[0]?.url).toBe("/api/jobs?status=scored&limit=10&company=a+b");
    expect(new Headers(requests[0]?.init.headers).get("authorization")).toBe("Bearer tok");
  });

  it("turns an API error body into ApiRequestError with its code", async () => {
    const { fetchImpl } = fakeFetch([
      { status: 409, body: { error: { code: "conflict", message: "status changed" } } },
    ]);
    const api = createApiClient({ baseUrl: "/api", getToken: () => null, fetch: fetchImpl });
    const error = await api.promoteJob("greenhouse:acme:1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({ status: 409, code: "conflict", message: "status changed" });
  });

  it("rejects a 2xx body that does not match the contract", async () => {
    const { fetchImpl } = fakeFetch([{ status: 200, body: { nope: true } }]);
    const api = createApiClient({ baseUrl: "/api", getToken: () => null, fetch: fetchImpl });
    await expect(api.getSettings()).rejects.toMatchObject({ code: "unknown" });
  });

  it("posts JSON bodies and escapes ids in paths", async () => {
    const { fetchImpl, requests } = fakeFetch([
      {
        status: 200,
        body: { flags: { pipelineEnabled: false, submissionsEnabled: false, updatedAt: null } },
      },
      { status: 404, body: { error: { code: "not_found", message: "no" } } },
    ]);
    const api = createApiClient({ baseUrl: "/api", getToken: () => "t", fetch: fetchImpl });
    await api.patchFlags({ pipelineEnabled: false });
    expect(requests[0]).toMatchObject({ url: "/api/settings/flags", init: { method: "PUT" } });
    expect(requests[0]?.init.body).toBe('{"pipelineEnabled":false}');
    await expect(api.skipApplication("lever:acme:a/b", {})).rejects.toMatchObject({ status: 404 });
    expect(requests[1]?.url).toBe("/api/applications/lever%3Aacme%3Aa%2Fb/skip");
  });
});
