import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import { unauthorized } from "./errors.ts";

/** Hono's bindings: the adapter puts the raw Lambda event on `c.env.event`. */
export interface AppEnv {
  Bindings: { event?: unknown };
  Variables: {
    /** The signed-in owner (Cognito subject) on user routes. */
    sub: string;
    /** The runner's id (a digest of its token) on `/runner/*` routes. */
    runnerId: string;
  };
}

/**
 * The claims API Gateway's JWT authorizer verified and attached (HTTP API payload 2.0). Only a
 * Cognito access token is accepted: that's what the authorizer validates the client id of.
 */
const AuthorizedEvent = z.looseObject({
  requestContext: z.looseObject({
    authorizer: z.looseObject({
      jwt: z.looseObject({
        claims: z.looseObject({ sub: z.string().min(1), token_use: z.literal("access") }),
      }),
    }),
  }),
});

/**
 * What the runner-token Lambda authorizer (runner-authorizer.ts) attaches on `/runner/*` routes.
 * The gateway only invokes the function when the authorizer answered `isAuthorized: true`.
 */
const RunnerAuthorizedEvent = z.looseObject({
  requestContext: z.looseObject({
    authorizer: z.looseObject({
      lambda: z.looseObject({ runnerId: z.string().min(1) }),
    }),
  }),
});

export function claimsOf(event: unknown): { sub: string } | null {
  const parsed = AuthorizedEvent.safeParse(event);
  return parsed.success ? { sub: parsed.data.requestContext.authorizer.jwt.claims.sub } : null;
}

export function runnerOf(event: unknown): { runnerId: string } | null {
  const parsed = RunnerAuthorizedEvent.safeParse(event);
  return parsed.success
    ? { runnerId: parsed.data.requestContext.authorizer.lambda.runnerId }
    : null;
}

/**
 * Defence in depth behind the gateway's authorizers: a route that somehow reached the function
 * without verified claims (a misconfigured route, a direct invoke) is still refused. Routes under
 * `runnerPathPrefix` need the runner authorizer's context and nothing else; every other route
 * needs the owner's JWT claims. Neither principal can use the other's routes.
 */
export function requireAuth(runnerPathPrefix: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    // Bindings are absent when the app is invoked without an event (tests, a stray direct call).
    const bindings = c.env as AppEnv["Bindings"] | undefined;
    if (c.req.path.startsWith(runnerPathPrefix)) {
      const runner = runnerOf(bindings?.event);
      if (runner === null) throw unauthorized();
      c.set("runnerId", runner.runnerId);
    } else {
      const claims = claimsOf(bindings?.event);
      if (claims === null) throw unauthorized();
      c.set("sub", claims.sub);
    }
    await next();
  };
}
