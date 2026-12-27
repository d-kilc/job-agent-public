import { mkdirSync } from "node:fs";
import { chromium, type BrowserContext, type Page, type Request } from "playwright-core";

export interface BrowserOptions {
  /** The dedicated Chrome profile (`.local/chrome-profile`): never your everyday one. */
  profileDir: string;
  /** Headed by default so you can watch and step in; tests run headless. */
  headless?: boolean;
  /** `JA_RUNNER_BROWSER=chromium` uses Playwright's Chromium instead of installed Google Chrome. */
  browser?: "chrome" | "chromium";
}

/** What run.ts needs from a browser; a fake stands in for it in the unit tests. */
export interface Session {
  page: Page;
  screenshot(path: string): Promise<void>;
  startTrace(): Promise<void>;
  stopTrace(path: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * Real Google Chrome with a persistent, runner-only profile (docs/runner.md#browser). Standard
 * Playwright, nothing else: no stealth plugins, no fingerprint changes, no proxies (invariant 4).
 */
export async function launch(options: BrowserOptions): Promise<BrowserContext> {
  mkdirSync(options.profileDir, { recursive: true });
  return chromium.launchPersistentContext(options.profileDir, {
    headless: options.headless ?? false,
    viewport: null,
    ...((options.browser ?? "chrome") === "chrome" ? { channel: "chrome" } : {}),
  });
}

export async function openSession(context: BrowserContext): Promise<Session> {
  const page = await context.newPage();
  return {
    page,
    screenshot: async (path) => {
      await page.screenshot({ path, fullPage: true });
    },
    startTrace: async () => {
      await context.tracing.start({ screenshots: true, snapshots: false, sources: false });
    },
    stopTrace: async (path) => {
      await context.tracing.stop({ path });
    },
    close: async () => {
      await page.close();
    },
  };
}

/** True for a request the dry-run block must abort: a POST to one of the ATS's hosts. */
export function isSubmissionRequest(
  request: Pick<Request, "method" | "url">,
  hosts: readonly string[],
): boolean {
  if (request.method() !== "POST") return false;
  let host: string;
  try {
    host = new URL(request.url()).hostname.toLowerCase();
  } catch {
    return false;
  }
  return hosts.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * Safety rule 5 (docs/runner.md#safety-rules): in dry-run and inspect modes the submit step is
 * never called, and as a second layer the context aborts every POST to the ATS, so even a stray
 * click cannot send an application.
 */
export async function blockSubmissions(
  context: BrowserContext,
  hosts: readonly string[],
  onBlocked: (url: string) => void = () => undefined,
): Promise<void> {
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (isSubmissionRequest(request, hosts)) {
      onBlocked(request.url());
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });
}
