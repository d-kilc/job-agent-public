import type { APIGatewayRequestAuthorizerEventV2 } from "aws-lambda";
import { describe, expect, it } from "vitest";
import {
  HASH_CACHE_MS,
  authorizeRunner,
  createHashReader,
  createRunnerAuthorizer,
  hashToken,
  runnerIdOf,
} from "./runner-authorizer.ts";

const TOKEN = "test-token-0123456789abcdef";
const HASH = hashToken(TOKEN);

describe("authorizeRunner", () => {
  it("accepts the bearer token whose hash is stored, and names the runner by the hash", () => {
    expect(authorizeRunner(`Bearer ${TOKEN}`, HASH)).toEqual({ runnerId: runnerIdOf(HASH) });
    expect(authorizeRunner(`bearer ${TOKEN}`, HASH.toUpperCase())).toEqual({
      runnerId: runnerIdOf(HASH),
    });
    expect(runnerIdOf(HASH)).toHaveLength(12);
  });

  it("refuses other tokens, other schemes, short tokens and an unset or malformed hash", () => {
    expect(authorizeRunner(`Bearer ${TOKEN}x`, HASH)).toBeNull();
    expect(authorizeRunner(`Bearer ${TOKEN.slice(0, -1)}`, HASH)).toBeNull();
    expect(authorizeRunner(`Basic ${TOKEN}`, HASH)).toBeNull();
    expect(authorizeRunner(TOKEN, HASH)).toBeNull();
    expect(authorizeRunner(undefined, HASH)).toBeNull();
    expect(authorizeRunner("Bearer short", hashToken("short"))).toBeNull();
    expect(authorizeRunner(`Bearer ${TOKEN}`, "unset")).toBeNull();
    expect(authorizeRunner(`Bearer ${TOKEN}`, "")).toBeNull();
    expect(authorizeRunner(`Bearer ${TOKEN}`, TOKEN)).toBeNull();
  });
});

function event(authorization?: string): APIGatewayRequestAuthorizerEventV2 {
  return {
    version: "2.0",
    type: "REQUEST",
    routeArn: "arn:aws:execute-api:us-east-1:123:abc/$default/POST/api/runner/claim",
    identitySource: [],
    routeKey: "ANY /api/runner/{proxy+}",
    rawPath: "/api/runner/claim",
    rawQueryString: "",
    cookies: [],
    headers: authorization === undefined ? {} : { authorization },
    queryStringParameters: {},
    requestContext: {} as APIGatewayRequestAuthorizerEventV2["requestContext"],
    pathParameters: {},
    stageVariables: {},
  };
}

describe("createRunnerAuthorizer", () => {
  it("authorises with the runner id in the context, and denies on a bad token, an unset secret or a read failure", async () => {
    const logs: string[] = [];
    const log = {
      warn: (m: string) => {
        logs.push(m);
      },
      error: (m: string) => {
        logs.push(m);
      },
    };
    const ok = createRunnerAuthorizer({ readHash: () => Promise.resolve(HASH), log });
    expect(await ok(event(`Bearer ${TOKEN}`))).toEqual({
      isAuthorized: true,
      context: { runnerId: runnerIdOf(HASH) },
    });
    expect(await ok(event("Bearer nope-nope-nope-nope"))).toMatchObject({ isAuthorized: false });
    expect(await ok(event())).toMatchObject({ isAuthorized: false });

    const unset = createRunnerAuthorizer({ readHash: () => Promise.resolve("unset"), log });
    expect(await unset(event(`Bearer ${TOKEN}`))).toMatchObject({ isAuthorized: false });

    const broken = createRunnerAuthorizer({
      readHash: () => Promise.reject(new Error("AccessDenied")),
      log,
    });
    // A failed read throws (an uncached 500 and a Lambda error for the alarm), never a cached deny.
    await expect(broken(event(`Bearer ${TOKEN}`))).rejects.toThrow("could not be read");
    expect(logs).toEqual([
      "runner token refused",
      "runner token refused",
      "runner token hash is unset: refusing",
      "could not read the runner token hash",
    ]);
    expect(JSON.stringify(logs)).not.toContain(TOKEN);
  });
});

describe("createHashReader", () => {
  it("reads once per cache window and treats an empty secret as unset", async () => {
    let clock = 0;
    let reads = 0;
    const values = [HASH, "", "rotated"];
    const client = {
      send: () => {
        const value = values[reads] ?? "rotated";
        reads += 1;
        return Promise.resolve({ SecretString: value } as never);
      },
    };
    const read = createHashReader(client, "job-agent/runner-token-hash", () => clock);
    expect(await read()).toBe(HASH);
    expect(await read()).toBe(HASH);
    expect(reads).toBe(1);
    clock = HASH_CACHE_MS;
    expect(await read()).toBe("unset");
    clock = 2 * HASH_CACHE_MS;
    expect(await read()).toBe("rotated");
    expect(reads).toBe(3);
  });
});
