import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

/**
 * In development, serve `/config.json` from the repo's `.env` (see `.env.example`) and proxy
 * `/api` to the deployed HTTP API, so the dev server works like the CloudFront distribution.
 * The production build knows nothing about the environment: `config.json` is generated at deploy.
 */
function devConfig(env: Record<string, string>): Plugin {
  return {
    name: "job-agent-dev-config",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/config.json", (_request, response) => {
        const config = {
          apiBaseUrl: "/api",
          auth: {
            region: env.AWS_REGION ?? "us-east-1",
            userPoolId: env.JA_USER_POOL_ID ?? "",
            clientId: env.JA_WEB_CLIENT_ID ?? "",
            domain: env.JA_LOGIN_HOST ?? "",
          },
        };
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(config));
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, new URL("../..", import.meta.url).pathname, "");
  const apiUrl = env.JA_API_URL ?? "";
  return {
    plugins: [react(), tailwindcss(), devConfig(env)],
    server: {
      proxy:
        apiUrl === ""
          ? undefined
          : { "/api": { target: apiUrl, changeOrigin: true, secure: true } },
    },
  };
});
