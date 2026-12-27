import { describe, expect, it } from "vitest";
import { loadWebConfig } from "./config.ts";

const respond = (status: number, body: unknown): typeof fetch => {
  return () => Promise.resolve(new Response(JSON.stringify(body), { status }));
};

describe("loadWebConfig", () => {
  it("parses a valid config.json", async () => {
    const config = await loadWebConfig(
      respond(200, {
        apiBaseUrl: "/api",
        auth: { region: "us-east-1", userPoolId: "p", clientId: "c", domain: "d" },
      }),
    );
    expect(config.auth.clientId).toBe("c");
  });

  it("fails clearly when the file is missing or malformed", async () => {
    await expect(loadWebConfig(respond(404, {}))).rejects.toThrow("HTTP 404");
    await expect(loadWebConfig(respond(200, { apiBaseUrl: 1 }))).rejects.toThrow("not a valid");
  });
});
