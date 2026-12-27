import type { Settings } from "@job-agent/core";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "../api/context.ts";

/** The same window as the stale-runner alarm (docs/infrastructure.md#observability). */
const RUNNER_STALE_MS = 48 * 60 * 60 * 1000;

/** True when approving really leads to a submission: switched on, and the runner checked in lately. */
export function runnerActive(settings: Settings, now: Date): boolean {
  const { flags, runner } = settings;
  return (
    flags.submissionsEnabled &&
    runner.lastHeartbeatAt !== null &&
    now.getTime() - Date.parse(runner.lastHeartbeatAt) < RUNNER_STALE_MS
  );
}

/** Null until the settings load, so pages don't claim either way. */
export function useRunnerActive(): boolean | null {
  const api = useApi();
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api.getSettings() });
  return settings.data === undefined ? null : runnerActive(settings.data, new Date());
}
