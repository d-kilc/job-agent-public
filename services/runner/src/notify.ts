import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export type Notify = (title: string, message: string) => Promise<void>;

/** AppleScript string literal: backslashes and double quotes escaped; the text is an argument, never a shell string. */
export function appleScriptNotification(title: string, message: string): string {
  const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  return `display notification ${quote(message)} with title ${quote(title)}`;
}

/** A macOS notification (docs/runner.md#challenges); a failure to notify never fails the run. */
export const notifyMac: Notify = async (title, message) => {
  try {
    await run("osascript", ["-e", appleScriptNotification(title, message)]);
  } catch {
    // Notifications are best-effort; the terminal log says the same thing.
  }
};
