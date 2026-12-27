import { describe, expect, it } from "vitest";
import { renderPlist } from "./launchd.ts";
import { appleScriptNotification } from "./notify.ts";

describe("renderPlist", () => {
  it("runs this Node on the entry file every 15 minutes with only PATH in the environment", () => {
    const plist = renderPlist({
      nodePath: "/Users/me/.nvm/versions/node/v26.0.0/bin/node",
      entryPath: "/Users/me/job-agent/services/runner/src/main.ts",
      workingDir: "/Users/me/job-agent",
      logDir: "/Users/me/.local/share/job-agent/logs",
      path: "/usr/bin:/bin:/opt/<x>",
    });
    expect(plist).toContain("<string>com.job-agent.runner</string>");
    expect(plist).toContain("<string>/Users/me/job-agent/services/runner/src/main.ts</string>");
    expect(plist).toContain("<string>run</string>");
    expect(plist).toContain("<key>StartInterval</key><integer>900</integer>");
    expect(plist).toContain("<key>RunAtLoad</key><false/>");
    expect(plist).toContain("<key>PATH</key><string>/usr/bin:/bin:/opt/&lt;x&gt;</string>");
    expect(plist).not.toMatch(/JA_RUNNER_TOKEN|AWS_|ANTHROPIC/);
    expect(plist).toContain("/Users/me/.local/share/job-agent/logs/runner.log");
  });
});

describe("appleScriptNotification", () => {
  it("quotes the text as AppleScript strings", () => {
    expect(appleScriptNotification("Job Agent", 'Complete the "check" (Acme – Role)')).toBe(
      'display notification "Complete the \\"check\\" (Acme – Role)" with title "Job Agent"',
    );
  });
});
