import { defineProject } from "vitest/config";

/** Unit tests only; the browser tests (`*.e2e.ts`) run with vitest.e2e.config.ts in their own CI job. */
export default defineProject({
  test: { exclude: ["**/node_modules/**", "**/*.e2e.ts"] },
});
