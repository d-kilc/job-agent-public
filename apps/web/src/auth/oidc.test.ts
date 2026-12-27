import type { WebConfig } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { logoutUrl, oidcSettings } from "./oidc.ts";

const config: WebConfig = {
  apiBaseUrl: "/api",
  auth: {
    region: "us-east-1",
    userPoolId: "us-east-1_abc123",
    clientId: "client1",
    domain: "job-agent-123.auth.us-east-1.amazoncognito.com",
  },
};

describe("oidc settings", () => {
  it("uses the user pool as issuer with the code flow, PKCE and no secret", () => {
    const settings = oidcSettings(config, "https://d1.cloudfront.net");
    expect(settings).toMatchObject({
      authority: "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_abc123",
      client_id: "client1",
      redirect_uri: "https://d1.cloudfront.net/",
      response_type: "code",
      scope: "openid email profile",
    });
    expect(settings).not.toHaveProperty("client_secret");
    expect(settings).not.toHaveProperty("disablePKCE");
  });

  it("builds the managed login logout URL back to the app", () => {
    expect(logoutUrl(config, "http://localhost:5173")).toBe(
      "https://job-agent-123.auth.us-east-1.amazoncognito.com/logout?client_id=client1&logout_uri=http%3A%2F%2Flocalhost%3A5173%2F",
    );
  });
});
