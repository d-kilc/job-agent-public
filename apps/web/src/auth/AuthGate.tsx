import type { WebConfig } from "@job-agent/core";
import type { UserManager } from "oidc-client-ts";
import { useEffect, useMemo, type ReactNode } from "react";
import { hasAuthParams, useAuth } from "react-oidc-context";
import { createApiClient } from "../api/client.ts";
import { ApiContext } from "../api/context.ts";
import { Notice } from "../components/Notice.tsx";
import { SessionContext, type Session } from "../session.ts";
import { logoutUrl } from "./oidc.ts";

/**
 * Renders its children only for a signed-in user. Anyone else is sent to the managed login page;
 * there is nothing to show without a session, so there is no public landing page.
 */
export function AuthGate({
  config,
  userManager,
  children,
}: {
  config: WebConfig;
  userManager: UserManager;
  children: ReactNode;
}) {
  const auth = useAuth();

  useEffect(() => {
    if (
      !auth.isLoading &&
      !auth.isAuthenticated &&
      auth.activeNavigator === undefined &&
      auth.error === undefined &&
      !hasAuthParams()
    ) {
      void auth.signinRedirect();
    }
  }, [auth]);

  // The token comes from the user manager's store at call time, so a silently renewed one is used.
  const client = useMemo(
    () =>
      createApiClient({
        baseUrl: config.apiBaseUrl,
        getToken: async () => (await userManager.getUser())?.access_token ?? null,
      }),
    [config.apiBaseUrl, userManager],
  );
  const email = auth.user?.profile.email;
  const session = useMemo<Session>(
    () => ({
      email: typeof email === "string" ? email : null,
      signOut: () => {
        void userManager.removeUser().then(() => {
          window.location.assign(logoutUrl(config, window.location.origin));
        });
      },
    }),
    [config, email, userManager],
  );

  if (auth.error !== undefined) {
    return (
      <Notice title="Sign-in failed">
        <p>{auth.error.message}</p>
        <button type="button" className="btn mt-4" onClick={() => void auth.signinRedirect()}>
          Try again
        </button>
      </Notice>
    );
  }
  if (!auth.isAuthenticated) {
    return <Notice title={auth.isLoading ? "Signing in…" : "Redirecting to sign in…"} />;
  }
  return (
    <SessionContext value={session}>
      <ApiContext value={client}>{children}</ApiContext>
    </SessionContext>
  );
}
