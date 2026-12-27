import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Every workspace package is its own Vitest project. Packages that need a
    // non-default environment (e.g. jsdom for the web app) add a vitest.config.ts.
    projects: ["apps/*", "packages/*", "services/*"],
    passWithNoTests: true,
  },
});
