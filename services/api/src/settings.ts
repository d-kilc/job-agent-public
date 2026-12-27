import {
  ConfigFileKind,
  isoDay,
  parseConfigFile,
  type Flags,
  type FlagsPatch,
  type PreferencesPutRequest,
  type PreferencesResponse,
  type SearchPreferences,
  type Settings,
} from "@job-agent/core";
import { PreconditionFailedError, configKey, type ObjectStore, type Store } from "@job-agent/store";
import { stringify } from "yaml";
import { ApiHttpError, conflict, notFound } from "./errors.ts";

/** Reads `config/preferences.yaml` straight from the bucket (never a cache: a PUT must be visible at once). */
export async function readPreferences(objects: ObjectStore): Promise<PreferencesResponse> {
  const object = await objects.get(configKey("preferences"));
  if (object === null) throw notFound("config/preferences.yaml (run `pnpm ja config push`)");
  const parsed = parseConfigFile("preferences", object.body);
  if (!parsed.ok) {
    throw new ApiHttpError(
      "internal",
      `config/preferences.yaml in the bucket is invalid; fix it locally and push: ${parsed.issues.join("; ")}`,
    );
  }
  return { preferences: parsed.value, etag: object.etag };
}

const PREFERENCES_HEADER =
  "# Search preferences. Edited in the web app (Settings) or locally; `ja config pull` syncs this file.\n";

/** Renders the document as YAML the schema parses back identically. */
export function renderPreferences(preferences: SearchPreferences): string {
  return PREFERENCES_HEADER + stringify(preferences, { lineWidth: 0 });
}

/**
 * `PUT /settings/preferences`: validated already, written only if the bucket still holds the
 * version the client loaded (`If-Match`), so a local push and a browser edit can't overwrite each other.
 */
export async function writePreferences(
  objects: ObjectStore,
  body: PreferencesPutRequest,
): Promise<PreferencesResponse> {
  try {
    const { etag } = await objects.put(
      configKey("preferences"),
      renderPreferences(body.preferences),
      {
        contentType: "application/yaml",
        ifMatch: body.etag,
      },
    );
    return { preferences: body.preferences, etag };
  } catch (error) {
    if (error instanceof PreconditionFailedError) {
      throw conflict("preferences changed since you loaded them; reload and apply your edit again");
    }
    throw error;
  }
}

export async function patchFlags(store: Store, patch: FlagsPatch, now: Date): Promise<Flags> {
  return store.flags.set(patch, now);
}

/** `GET /settings`: switches, today's spend against the budget, caps, config versions, the last run. */
export async function buildSettings(store: Store, now: Date): Promise<Settings> {
  const day = isoDay(now);
  const [flags, { preferences }, spend, submissionsToday, run, heads, runner] = await Promise.all([
    store.flags.get(),
    readPreferences(store.objects),
    store.counters.llmSpend(day),
    store.counters.submissions(day),
    store.runs.latest(now),
    Promise.all(ConfigFileKind.options.map((kind) => store.objects.head(configKey(kind)))),
    store.runner.get(),
  ]);
  const budgetUsd = preferences.spend.dailyLlmBudgetUsd;
  const config = Object.fromEntries(
    ConfigFileKind.options.map((kind, i) => [kind, heads[i] ?? null]),
  ) as Settings["config"];
  return {
    flags,
    spend: {
      ...spend,
      budgetUsd,
      usedPercent: Math.round((spend.costUsd / budgetUsd) * 1000) / 10,
    },
    autonomy: preferences.autonomy,
    submissionsToday,
    runner,
    config,
    discovery:
      run === null
        ? null
        : {
            startedAt: run.startedAt,
            finishedAt: run.finishedAt,
            totalJobs: run.totalJobs,
            failedCompanies: run.failedCompanies,
            newCount: run.newCount,
            closedCount: run.closedCount,
            enqueuedCount: run.enqueuedCount,
            pendingCount: run.pendingCount,
          },
  };
}
