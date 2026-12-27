import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AuthProvider } from "react-oidc-context";
import { RouterProvider, createBrowserRouter } from "react-router";
import { AuthGate } from "./auth/AuthGate.tsx";
import { createUserManager } from "./auth/oidc.ts";
import { dropStaleCallback } from "./auth/stale-callback.ts";
import { Notice } from "./components/Notice.tsx";
import { loadWebConfig } from "./config.ts";
import "./index.css";
import { routes } from "./routes.tsx";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 10_000 } },
});
const router = createBrowserRouter(routes);

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("#root element missing from index.html");
const root = createRoot(rootElement);

/** Drops the `?code=&state=` the login page sent us back with, once the session is stored. */
function onSigninCallback(): void {
  window.history.replaceState({}, document.title, window.location.pathname);
}

loadWebConfig().then(
  async (config) => {
    const userManager = createUserManager(config, window.location.origin);
    await dropStaleCallback(userManager);
    root.render(
      <StrictMode>
        <AuthProvider userManager={userManager} onSigninCallback={onSigninCallback}>
          <AuthGate config={config} userManager={userManager}>
            <QueryClientProvider client={queryClient}>
              <RouterProvider router={router} />
            </QueryClientProvider>
          </AuthGate>
        </AuthProvider>
      </StrictMode>,
    );
  },
  (error: unknown) => {
    root.render(
      <Notice title="The app is not configured">
        {error instanceof Error ? error.message : String(error)}
      </Notice>,
    );
  },
);
