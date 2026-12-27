import type { WebConfig } from "@job-agent/core";
import { UserManager, type UserManagerSettings } from "oidc-client-ts";

/**
 * Sign-in settings for Cognito's managed login: authorization code with PKCE, no client secret
 * (docs/frontend-and-api.md#auth). The user pool is the OIDC issuer; oidc-client-ts reads its
 * discovery document from there and keeps the session in sessionStorage.
 */
export function oidcSettings(config: WebConfig, origin: string): UserManagerSettings {
  const { region, userPoolId, clientId } = config.auth;
  return {
    authority: `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`,
    client_id: clientId,
    redirect_uri: `${origin}/`,
    scope: "openid email profile",
    response_type: "code",
    // Cognito's discovery document has no end_session_endpoint; sign-out goes to `logoutUrl`.
    automaticSilentRenew: true,
  };
}

export function createUserManager(config: WebConfig, origin: string): UserManager {
  return new UserManager(oidcSettings(config, origin));
}

/** Cognito's logout endpoint; `logout_uri` must be one of the client's sign-out URLs. */
export function logoutUrl(config: WebConfig, origin: string): string {
  const params = new URLSearchParams({ client_id: config.auth.clientId, logout_uri: `${origin}/` });
  return `https://${config.auth.domain}/logout?${params.toString()}`;
}
