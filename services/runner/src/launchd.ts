import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const LAUNCHD_LABEL = "com.job-agent.runner";
/** How often launchd starts `ja-runner run` (docs/runner.md#commands). */
export const RUN_EVERY_SECONDS = 15 * 60;

export function plistPath(home = homedir()): string {
  return join(home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
}

function xml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The agent definition: this Node, this entry file, `run`, every 15 minutes while you are logged
 * in, logs under the state directory. Only PATH is passed through, so the agent sees no secrets
 * from your shell; the token comes from the Keychain.
 */
export function renderPlist(options: {
  nodePath: string;
  entryPath: string;
  workingDir: string;
  logDir: string;
  path: string;
}): string {
  const args = [options.nodePath, options.entryPath, "run"];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    `  <key>Label</key><string>${LAUNCHD_LABEL}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...args.map((a) => `    <string>${xml(a)}</string>`),
    "  </array>",
    `  <key>WorkingDirectory</key><string>${xml(options.workingDir)}</string>`,
    `  <key>StartInterval</key><integer>${String(RUN_EVERY_SECONDS)}</integer>`,
    "  <key>RunAtLoad</key><false/>",
    "  <key>ProcessType</key><string>Interactive</string>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    `    <key>PATH</key><string>${xml(options.path)}</string>`,
    "  </dict>",
    `  <key>StandardOutPath</key><string>${xml(join(options.logDir, "runner.log"))}</string>`,
    `  <key>StandardErrorPath</key><string>${xml(join(options.logDir, "runner.log"))}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/** Writes the plist and (re)loads it. Returns what was done, for the command to print. */
export async function installAgent(options: Parameters<typeof renderPlist>[0]): Promise<string> {
  const path = plistPath();
  await mkdir(dirname(path), { recursive: true });
  await mkdir(options.logDir, { recursive: true });
  await writeFile(path, renderPlist(options));
  const domain = `gui/${String(process.getuid?.() ?? 501)}`;
  await run("launchctl", ["bootout", domain, path]).catch(() => undefined);
  await run("launchctl", ["bootstrap", domain, path]);
  return path;
}

export async function uninstallAgent(): Promise<string> {
  const path = plistPath();
  const domain = `gui/${String(process.getuid?.() ?? 501)}`;
  await run("launchctl", ["bootout", domain, path]).catch(() => undefined);
  // Without the file gone, launchd would load the agent again at the next login.
  await rm(path, { force: true });
  return path;
}
