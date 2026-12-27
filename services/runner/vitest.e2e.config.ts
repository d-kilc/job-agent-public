import { defineProject } from "vitest/config";

/** The adapter tests against fixture forms in a real (headless) Chromium: `pnpm --filter @job-agent/runner test:e2e`. */
export default defineProject({
  test: {
    include: ["src/**/*.e2e.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
