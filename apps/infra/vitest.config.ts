import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    // Synthesizing stacks takes a few seconds.
    testTimeout: 60_000,
  },
});
