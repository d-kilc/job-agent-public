import { createHash, timingSafeEqual } from "node:crypto";
import { Logger } from "@aws-lambda-powertools/logger";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import type {
  APIGatewayRequestAuthorizerEventV2,
  APIGatewaySimpleAuthorizerWithContextResult,
} from "aws-lambda";
import { z } from "zod";

/**
 * The Lambda authorizer on `/api/runner/*` (docs/runner.md#authentication). The runner sends
 * `Authorization: Bearer <token>`; the token never leaves the owner's Mac except in that header,
 * and the cloud keeps only its SHA-256 (the `job-agent/runner-token-hash` secret). A match
 * attaches `runnerId`, the short digest the pipeline records as the lease owner.
 */

/** What apps/infra creates the secret with (UNSET_SECRET_VALUE in lib/data-stack.ts). */
const UNSET_SECRET_VALUE = "unset";
/** How long a read hash is trusted before it is fetched again, so a rotated token takes effect. */
export const HASH_CACHE_MS = 5 * 60 * 1000;
export const RUNNER_ID_LENGTH = 12;

export type RunnerAuthResult = APIGatewaySimpleAuthorizerWithContextResult<{ runnerId: string }>;

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** The id the API records for this token: a prefix of its hash, safe to log. */
export function runnerIdOf(tokenHash: string): string {
  return tokenHash.slice(0, RUNNER_ID_LENGTH);
}

const HexHash = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * Pure check: the bearer token's hash against the stored one, compared in constant time.
 * An unset or malformed stored hash refuses everything.
 */
export function authorizeRunner(
  authorization: string | undefined,
  storedHash: string,
): { runnerId: string } | null {
  const stored = HexHash.safeParse(storedHash.trim().toLowerCase());
  if (!stored.success) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authorization?.trim() ?? "");
  if (match === null) return null;
  const token = match[1];
  if (token === undefined || token.length < 16 || token.length > 512) return null;
  const presented = Buffer.from(hashToken(token), "hex");
  const expected = Buffer.from(stored.data, "hex");
  if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) return null;
  return { runnerId: runnerIdOf(stored.data) };
}

export const DENY: RunnerAuthResult = { isAuthorized: false, context: { runnerId: "" } };

export interface AuthorizerDeps {
  readHash: () => Promise<string>;
  log: Pick<Logger, "warn" | "error">;
}

export function createRunnerAuthorizer(deps: AuthorizerDeps) {
  return async (event: APIGatewayRequestAuthorizerEventV2): Promise<RunnerAuthResult> => {
    let stored: string;
    try {
      stored = await deps.readHash();
    } catch (error) {
      deps.log.error("could not read the runner token hash", {
        error: error instanceof Error ? error.message : String(error),
      });
      // Throw rather than deny: API Gateway answers 500 without caching a verdict, and the
      // failure counts as a Lambda error, so the error-rate alarm sees a broken secret read.
      throw new Error("the runner token hash could not be read", { cause: error });
    }
    if (stored === UNSET_SECRET_VALUE) {
      deps.log.warn("runner token hash is unset: refusing", {});
      return DENY;
    }
    const headers = event.headers ?? {};
    const header = headers.authorization ?? headers.Authorization;
    const result = authorizeRunner(header, stored);
    if (result === null) {
      deps.log.warn("runner token refused", { path: event.rawPath });
      return DENY;
    }
    return { isAuthorized: true, context: { runnerId: result.runnerId } };
  };
}

/** Reads the hash at most once per `HASH_CACHE_MS`; a failed read is retried next time. */
export function createHashReader(
  client: Pick<SecretsManagerClient, "send">,
  secretId: string,
  now: () => number = Date.now,
): () => Promise<string> {
  let cached: { value: string; at: number } | null = null;
  return async () => {
    if (cached !== null && now() - cached.at < HASH_CACHE_MS) return cached.value;
    const out = await client.send(new GetSecretValueCommand({ SecretId: secretId }));
    const value = out.SecretString?.trim() ?? "";
    cached = { value: value === "" ? UNSET_SECRET_VALUE : value, at: now() };
    return cached.value;
  };
}

const Env = z.object({
  RUNNER_TOKEN_SECRET_NAME: z.string().min(1),
  AWS_REGION: z.string().min(1).optional(),
});

let live: ReturnType<typeof createRunnerAuthorizer> | undefined;

/** Lambda entry point. The hash is read lazily and cached; the token itself is never logged. */
export function handler(event: APIGatewayRequestAuthorizerEventV2): Promise<RunnerAuthResult> {
  if (live === undefined) {
    const env = Env.parse(process.env);
    const logger = new Logger({ serviceName: "runner-authorizer" });
    live = createRunnerAuthorizer({
      readHash: createHashReader(
        new SecretsManagerClient({ region: env.AWS_REGION }),
        env.RUNNER_TOKEN_SECRET_NAME,
      ),
      log: logger,
    });
  }
  return live(event);
}
