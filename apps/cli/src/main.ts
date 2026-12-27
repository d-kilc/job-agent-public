#!/usr/bin/env node
// The `ja` command. Node 26 runs this file directly (type stripping), so there is no build step.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { defineCommand, runMain } from "citty";
import { config } from "./commands/config.ts";
import { discover } from "./commands/discover.ts";
import { evalCommand } from "./commands/eval.ts";
import { evaluate } from "./commands/evaluate.ts";
import { purge } from "./commands/purge.ts";
import { render } from "./commands/render.ts";
import { tailor } from "./commands/tailor.ts";
import { resolveRepoRoot } from "./fs.ts";

// `.env` (gitignored) holds AWS_PROFILE, AWS_REGION, JA_BUCKET, JA_TABLE and optionally ANTHROPIC_API_KEY.
// Variables already set in the shell win.
try {
  const envFile = join(resolveRepoRoot(), ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
} catch {
  // Outside the repo: commands report that themselves.
}

const main = defineCommand({
  meta: {
    name: "ja",
    version: "0.0.0",
    description: "Job Agent: discover postings, score fit, tailor applications, review, apply.",
  },
  subCommands: { config, discover, evaluate, eval: evalCommand, tailor, render, purge },
});

await runMain(main);
