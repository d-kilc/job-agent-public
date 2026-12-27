import type { UserManager } from "oidc-client-ts";
import { hasAuthParams } from "react-oidc-context";

const DROPPED_AT_KEY = "ja.stale-callback-dropped-at";
/** A second stale return this soon means the browser isn't keeping sign-in state at all. */
const RETRY_WINDOW_MS = 60_000;

/**
 * Forgets a login callback (`?code=&state=`) this browser has no matching sign-in for: an address
 * reopened from history, a bookmark or autocomplete, or a login page left open until its state
 * expired. The gate then signs in afresh instead of failing with "No matching state found in
 * storage". The unmatched code is never used, so the check still stops forged callbacks. Dropped
 * at most once a minute, so storage that never persists shows the error rather than looping.
 */
export async function dropStaleCallback(
  userManager: Pick<UserManager, "settings">,
  now: () => number = Date.now,
): Promise<void> {
  if (!hasAuthParams()) return;
  const state = new URLSearchParams(window.location.search).get("state");
  if (state === null) return;
  try {
    if ((await userManager.settings.stateStore.get(state)) !== null) return;
    const droppedAt = Number(window.sessionStorage.getItem(DROPPED_AT_KEY) ?? 0);
    if (now() - droppedAt < RETRY_WINDOW_MS) return;
    window.sessionStorage.setItem(DROPPED_AT_KEY, String(now()));
  } catch {
    // Storage is blocked: leave the callback for the provider to report.
    return;
  }
  window.history.replaceState({}, document.title, window.location.pathname);
}
