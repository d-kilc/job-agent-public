import { isoDay, type ApplicationStatus, type RunnerStatusResponse } from "@job-agent/core";
import type { ConfigLoader, Store } from "@job-agent/store";

async function count(store: Store, status: ApplicationStatus): Promise<number> {
  let total = 0;
  let cursor: string | null = null;
  do {
    const page = await store.applications.listByStatus(status, { cursor, limit: 100 });
    total += page.items.length;
    cursor = page.cursor;
  } while (cursor !== null);
  return total;
}

/** `GET /runner/status`: the flags, the queue and today's count, for `ja-runner status`. */
export async function runnerStatus(deps: {
  store: Store;
  config: ConfigLoader;
  now: () => Date;
}): Promise<RunnerStatusResponse> {
  const [flags, approved, submitting, submissionsToday, runner, preferences] = await Promise.all([
    deps.store.flags.get(),
    count(deps.store, "approved"),
    count(deps.store, "submitting"),
    deps.store.counters.submissions(isoDay(deps.now())),
    deps.store.runner.get(),
    deps.config.load("preferences"),
  ]);
  return {
    submissionsEnabled: flags.submissionsEnabled,
    pipelineEnabled: flags.pipelineEnabled,
    approved,
    submitting,
    submissionsToday,
    dailySubmissionCap: preferences.value.autonomy.dailySubmissionCap,
    runner,
  };
}
