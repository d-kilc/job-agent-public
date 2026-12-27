#!/usr/bin/env node
// The `ja-runner` command (docs/runner.md#commands). Node 26 runs this file directly.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { defineCommand, runMain } from "citty";
import type { BrowserContext } from "playwright-core";
import { adapterFor } from "./adapters/index.ts";
import { greenhouseAdapter } from "./adapters/greenhouse.ts";
import { createRunnerApi, type RunnerApi } from "./api.ts";
import { blockSubmissions, launch, openSession } from "./browser.ts";
import { readConfig, writeConfig, type RunnerConfig } from "./config.ts";
import {
  dryRun,
  fetchQuestions,
  planFromProfile,
  readLocalProfile,
  sanitizedHtml,
} from "./dry-run.ts";
import { createTransfer, withTempDir } from "./files.ts";
import { createKeychain, generateToken } from "./keychain.ts";
import { acquireRunLock } from "./lock.ts";
import { installAgent, uninstallAgent } from "./launchd.ts";
import { notifyMac } from "./notify.ts";
import { DEFAULT_WAITS, runOnce, type RunLogger } from "./run.ts";
import { RUNNER_VERSION } from "./version.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");

/** Lines to the terminal (and the launchd log). Keys and outcomes only, never values. */
const log: RunLogger = {
  info: (message, data) => {
    console.log(line("info", message, data));
  },
  warn: (message, data) => {
    console.warn(line("warn", message, data));
  },
  error: (message, data) => {
    console.error(line("error", message, data));
  },
};
function line(level: string, message: string, data?: Record<string, unknown>): string {
  return `${new Date().toISOString()} ${level} ${message}${data === undefined ? "" : ` ${JSON.stringify(data)}`}`;
}

async function withErrors(body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

async function requireConfig(): Promise<RunnerConfig> {
  const config = await readConfig();
  if (config === null) throw new Error("not configured: run `ja-runner login <web url>` first");
  return config;
}

async function requireApi(config: RunnerConfig): Promise<RunnerApi> {
  const token = await createKeychain().read();
  if (token === null) throw new Error("no runner token in the Keychain: run `ja-runner login`");
  return createRunnerApi({ baseUrl: config.apiUrl, token });
}

function browserChoice(): "chrome" | "chromium" {
  return process.env.JA_RUNNER_BROWSER === "chromium" ? "chromium" : "chrome";
}

const login = defineCommand({
  meta: {
    name: "login",
    description:
      "Generate a runner token, store it in the macOS Keychain, and print the hash to store in Secrets Manager",
  },
  args: {
    url: {
      type: "positional",
      description: "The web app's URL (the WebUrl stack output), e.g. https://d123.cloudfront.net",
      required: false,
    },
    stateDir: {
      type: "string",
      description:
        "Where the runner keeps its Chrome profile and logs (default: ~/.local/share/job-agent)",
    },
  },
  run({ args }) {
    return withErrors(async () => {
      const existing = await readConfig();
      const apiUrl = args.url ?? existing?.apiUrl;
      if (apiUrl === undefined)
        throw new Error("give the web app URL the first time: ja-runner login <url>");
      const config: RunnerConfig = {
        apiUrl,
        stateDir:
          args.stateDir ??
          existing?.stateDir ??
          join(process.env.HOME ?? "~", ".local/share/job-agent"),
      };
      const path = await writeConfig(config);
      const token = generateToken();
      await createKeychain().write(token);
      const hash = createHash("sha256").update(token, "utf8").digest("hex");
      console.log(`Configuration written to ${path}.`);
      console.log(
        "A new runner token is in the Keychain (service job-agent, account runner-token).",
      );
      console.log("Store its hash in the cloud (the token itself never leaves this Mac):\n");
      console.log(
        `  aws secretsmanager put-secret-value --secret-id job-agent/runner-token-hash --secret-string ${hash}\n`,
      );
      console.log(
        "The API refuses the runner until the hash is stored, and for up to 10 minutes after (two 5-minute caches). Then: ja-runner status",
      );
    });
  },
});

const status = defineCommand({
  meta: { name: "status", description: "The token, the API, the flags and the queue" },
  run() {
    return withErrors(async () => {
      const config = await requireConfig();
      console.log(`API: ${config.apiUrl}`);
      const token = await createKeychain().read();
      console.log(`Token: ${token === null ? "missing (run ja-runner login)" : "in the Keychain"}`);
      if (token === null) return;
      const api = createRunnerApi({ baseUrl: config.apiUrl, token });
      const s = await api.status();
      console.log(`Submissions: ${s.submissionsEnabled ? "ON" : "off (kill switch)"}`);
      console.log(`Pipeline: ${s.pipelineEnabled ? "running" : "paused"}`);
      console.log(
        `Approved, waiting: ${String(s.approved)} · submitting now: ${String(s.submitting)}`,
      );
      console.log(
        `Today: ${String(s.submissionsToday)} of ${String(s.dailySubmissionCap)} claims (each claim uses one of the day's submissions)`,
      );
      console.log(
        `Last heartbeat: ${s.runner.lastHeartbeatAt ?? "never"}${s.runner.runnerVersion === null ? "" : ` (ja-runner ${s.runner.runnerVersion})`}`,
      );
    });
  },
});

const run = defineCommand({
  meta: {
    name: "run",
    description:
      "Claim and process approved applications, then exit (what launchd runs every 15 minutes)",
  },
  args: {
    max: { type: "string", description: "At most this many applications per run", default: "3" },
  },
  run({ args }) {
    return withErrors(async () => {
      const config = await requireConfig();
      const api = await requireApi(config);
      const max = Math.max(1, Number.parseInt(args.max, 10) || 1);
      await mkdir(config.stateDir, { recursive: true });
      const release = await acquireRunLock(join(config.stateDir, "run.lock"));
      if (release === null) {
        console.log("Another ja-runner run is in progress; nothing to do.");
        return;
      }
      const browser: { context: BrowserContext | null } = { context: null };
      try {
        const summary = await runOnce(
          {
            api,
            openSession: async () => {
              browser.context ??= await launch({
                profileDir: join(config.stateDir, "chrome-profile"),
                browser: browserChoice(),
              });
              return openSession(browser.context);
            },
            adapterFor,
            transfer: createTransfer(),
            notify: notifyMac,
            withTempDir,
            sleep: (ms) => sleep(ms),
            log,
            waits: DEFAULT_WAITS,
            runnerVersion: RUNNER_VERSION,
          },
          max,
        );
        for (const { jobId, result } of summary.attempts) {
          const what =
            result.kind === "reported"
              ? `${result.body.outcome}${result.body.outcome === "needs_attention" ? ` (${result.body.reason})` : ""}`
              : result.kind;
          console.log(`${jobId}: ${what}`);
        }
        console.log(
          `Done: ${String(summary.attempts.length)} attempt(s); stopped because ${summary.stoppedBecause}.`,
        );
      } finally {
        await browser.context?.close().catch(() => undefined);
        await release();
      }
    });
  },
});

const dryRunCommand = defineCommand({
  meta: {
    name: "dry-run",
    description:
      "Fill a live Greenhouse form from your profile and answer bank, screenshot it, and never submit",
  },
  args: {
    url: { type: "positional", description: "The posting's URL", required: true },
    resume: {
      type: "string",
      description: "A resume PDF to attach (default: file fields are skipped)",
    },
    out: {
      type: "string",
      description: "Where to write the screenshot (default: .local/dry-runs)",
    },
    headless: { type: "boolean", description: "Run without a window", default: false },
  },
  run({ args }) {
    return withErrors(async () => {
      const outDir = args.out ?? join(REPO_ROOT, ".local", "dry-runs");
      await mkdir(outDir, { recursive: true });
      const local = await readLocalProfile(REPO_ROOT);
      const questions = await fetchQuestions(args.url, fetch, new Date());
      const plan = planFromProfile(questions, local);
      const adapter = adapterFor(args.url);
      if (adapter === null) throw new Error("no adapter for that URL");
      const blocked: string[] = [];
      const context = await launch({
        profileDir: join(REPO_ROOT, ".local", "chrome-profile-dry-run"),
        headless: args.headless,
        browser: browserChoice(),
      });
      try {
        await blockSubmissions(context, adapter.submissionHosts, (url) => blocked.push(url));
        const session = await openSession(context);
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const report = await dryRun(
          session,
          adapter,
          {
            url: args.url,
            plan,
            questions,
            files: { resume: args.resume ?? null, coverLetter: null },
            screenshotPath: join(outDir, `${stamp}.png`),
          },
          log,
        );
        await session.close();
        if (report.closed) {
          console.log("The posting is closed.");
          return;
        }
        console.log(
          `Plan: ${String(plan.length)} field(s); filled ${String(report.filled.length)}.`,
        );
        if (report.compare !== null && !report.compare.ok) {
          console.log(`Would stop with form_changed:\n  ${report.compare.reasons.join("\n  ")}`);
        }
        for (const f of report.failed) console.log(`  not filled: ${f.key} (${f.reason})`);
        const unplanned = questions.questions
          .filter((q) => !plan.some((p) => p.fieldKey === q.key))
          .map((q) => `${q.key}${q.required ? "*" : ""}`);
        if (unplanned.length > 0) {
          console.log(
            `Not in the plan (open or free-text; a real run has reviewed answers): ${unplanned.join(", ")}`,
          );
        }
        console.log(`Screenshot: ${report.screenshot}`);
        console.log(`Blocked submissions: ${String(blocked.length)} (nothing was submitted).`);
      } finally {
        await context.close().catch(() => undefined);
      }
    });
  },
});

const inspect = defineCommand({
  meta: {
    name: "inspect",
    description: "Snapshot a form's fields; optionally save a sanitised HTML fixture",
  },
  args: {
    url: { type: "positional", description: "The posting's URL", required: true },
    saveFixture: {
      type: "string",
      description:
        "Write a sanitised copy of the page here (e.g. services/runner/fixtures/greenhouse/<name>.html)",
    },
    headless: { type: "boolean", description: "Run without a window", default: false },
  },
  run({ args }) {
    return withErrors(async () => {
      const adapter = adapterFor(args.url) ?? greenhouseAdapter;
      const context = await launch({
        profileDir: join(REPO_ROOT, ".local", "chrome-profile-dry-run"),
        headless: args.headless,
        browser: browserChoice(),
      });
      try {
        await blockSubmissions(context, adapter.submissionHosts);
        const session = await openSession(context);
        const opened = await adapter.open(session.page, args.url);
        if (opened === "closed") {
          console.log("The posting is closed.");
          return;
        }
        const snapshot = await adapter.inspect(session.page);
        for (const f of snapshot.fields) {
          console.log(
            `${f.required ? "*" : " "} ${f.key.padEnd(28)} ${f.kind.padEnd(12)} ${f.label}${f.options.length > 0 ? ` [${f.options.join(" | ")}]` : ""}${f.derived ? " (derived)" : ""}`,
          );
        }
        if (args.saveFixture !== undefined) {
          const html = await sanitizedHtml(session);
          await mkdir(dirname(args.saveFixture), { recursive: true });
          await writeFile(args.saveFixture, html);
          console.log(
            `Fixture written to ${args.saveFixture}. Replace any personal data before committing it.`,
          );
        }
        await session.close();
      } finally {
        await context.close().catch(() => undefined);
      }
    });
  },
});

const install = defineCommand({
  meta: {
    name: "install",
    description: "Install the launchd agent that runs `ja-runner run` every 15 minutes",
  },
  args: { uninstall: { type: "boolean", description: "Remove the agent instead", default: false } },
  run({ args }) {
    return withErrors(async () => {
      if (args.uninstall) {
        console.log(`Removed ${await uninstallAgent()}`);
        return;
      }
      const config = await requireConfig();
      const path = await installAgent({
        nodePath: process.execPath,
        entryPath: fileURLToPath(import.meta.url),
        workingDir: REPO_ROOT,
        logDir: join(config.stateDir, "logs"),
        path: process.env.PATH ?? "/usr/bin:/bin",
      });
      console.log(`Installed ${path}: ja-runner run every 15 minutes while you are logged in.`);
      console.log(`Logs: ${join(config.stateDir, "logs", "runner.log")}`);
    });
  },
});

const main = defineCommand({
  meta: {
    name: "ja-runner",
    version: RUNNER_VERSION,
    description:
      "Job Agent's local submission runner: claims approved applications and fills the forms in Chrome.",
  },
  subCommands: { login, status, run, "dry-run": dryRunCommand, inspect, install },
});

if (!existsSync(join(REPO_ROOT, "pnpm-workspace.yaml"))) {
  console.warn("warning: ja-runner expects to run from the job-agent checkout");
}

await runMain(main);
