import { createHash } from "node:crypto";
import { join } from "node:path";
import { ConfigFileKind, parseConfigFile } from "@job-agent/core";
import { PreconditionFailedError, configKey, type ObjectStore } from "@job-agent/store";
import { z } from "zod";
import { configFiles } from "./commands/config-validate.ts";

/** What `ja config push/pull` remembers between runs: the remote ETag and local content it last synced. */
export const SYNC_STATE_FILE = join(".local", "config-sync.json");

export const SyncState = z.object({
  version: z.literal(1),
  bucket: z.string().nullable(),
  files: z.partialRecord(
    ConfigFileKind,
    z.object({
      /** The S3 ETag of the remote object when it was last pushed or pulled. */
      etag: z.string(),
      /** MD5 of the local file at that moment, to detect local edits since. */
      localHash: z.string(),
      syncedAt: z.string(),
    }),
  ),
});
export type SyncState = z.infer<typeof SyncState>;

export const EMPTY_STATE: SyncState = { version: 1, bucket: null, files: {} };

export interface SyncDeps {
  objects: ObjectStore;
  bucket: string;
  readFile: (relativePath: string) => Promise<string | null>;
  writeFile: (relativePath: string, text: string) => Promise<void>;
  now: () => Date;
}

export type PushAction = "uploaded" | "created" | "unchanged" | "missing" | "invalid" | "conflict";
export type PullAction = "downloaded" | "unchanged" | "no_remote" | "conflict";

export interface SyncFileResult<A extends string> {
  kind: ConfigFileKind;
  path: string;
  action: A;
  detail?: string;
}

export interface SyncResult<A extends string> {
  ok: boolean;
  files: SyncFileResult<A>[];
}

export function localHash(text: string): string {
  return createHash("md5").update(text).digest("hex");
}

export async function readSyncState(deps: Pick<SyncDeps, "readFile">): Promise<SyncState> {
  const text = await deps.readFile(SYNC_STATE_FILE);
  if (text === null) return EMPTY_STATE;
  const parsed = SyncState.safeParse(JSON.parse(text));
  return parsed.success ? parsed.data : EMPTY_STATE;
}

async function writeSyncState(deps: Pick<SyncDeps, "writeFile">, state: SyncState): Promise<void> {
  await deps.writeFile(SYNC_STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);
}

/** A state whose files were synced against another bucket is meaningless; start over. */
function stateFor(state: SyncState, bucket: string): SyncState {
  return state.bucket === bucket ? state : { ...EMPTY_STATE, bucket };
}

const ALL_KINDS: readonly ConfigFileKind[] = ConfigFileKind.options;

/**
 * Validates every local config file, then uploads the ones that changed. A remote file that
 * changed since the last pull is never overwritten without `force` (D-011: an answer saved in the
 * web app must not be clobbered by a stale local file); the upload itself is conditional on the
 * ETag just read, so a concurrent change still can't be lost.
 */
export async function pushConfig(
  deps: SyncDeps,
  options: { kinds?: readonly ConfigFileKind[]; force?: boolean } = {},
): Promise<SyncResult<PushAction>> {
  const kinds = options.kinds ?? ALL_KINDS;
  const state = stateFor(await readSyncState(deps), deps.bucket);
  const files: SyncFileResult<PushAction>[] = [];
  const valid: { kind: ConfigFileKind; path: string; text: string }[] = [];

  for (const kind of kinds) {
    const { path } = configFiles[kind];
    const text = await deps.readFile(path);
    if (text === null) {
      files.push({ kind, path, action: "missing" });
      continue;
    }
    const parsed = parseConfigFile(kind, text);
    if (!parsed.ok) {
      files.push({ kind, path, action: "invalid", detail: parsed.issues.join("; ") });
      continue;
    }
    valid.push({ kind, path, text });
  }
  // Nothing is uploaded while any file is invalid: the cloud never sees a half-valid config.
  if (files.some((f) => f.action === "invalid")) return { ok: false, files };

  const syncedAt = deps.now().toISOString();
  for (const { kind, path, text } of valid) {
    const key = configKey(kind);
    const remote = await deps.objects.get(key);
    const last = state.files[kind];
    try {
      if (remote === null) {
        const { etag } = await deps.objects.put(key, text, {
          contentType: "application/yaml",
          ifNoneMatch: "*",
        });
        state.files[kind] = { etag, localHash: localHash(text), syncedAt };
        files.push({ kind, path, action: "created" });
      } else if (remote.body === text) {
        state.files[kind] = { etag: remote.etag, localHash: localHash(text), syncedAt };
        files.push({ kind, path, action: "unchanged" });
      } else if (last !== undefined && last.etag !== remote.etag && options.force !== true) {
        files.push({
          kind,
          path,
          action: "conflict",
          detail: "the remote file changed since your last sync: pull first, or --force",
        });
      } else if (last === undefined && options.force !== true) {
        files.push({
          kind,
          path,
          action: "conflict",
          detail: "a remote file exists that was never pulled here: pull first, or --force",
        });
      } else {
        const { etag } = await deps.objects.put(key, text, {
          contentType: "application/yaml",
          ifMatch: remote.etag,
        });
        state.files[kind] = { etag, localHash: localHash(text), syncedAt };
        files.push({ kind, path, action: "uploaded" });
      }
    } catch (error) {
      if (!(error instanceof PreconditionFailedError)) throw error;
      files.push({
        kind,
        path,
        action: "conflict",
        detail: "the remote file changed while pushing: pull and try again",
      });
    }
  }
  await writeSyncState(deps, state);
  return { ok: files.every((f) => f.action !== "conflict"), files };
}

/**
 * Downloads the remote config files. A local file edited since the last sync is not overwritten
 * without `force`: push it first, or discard the edits.
 */
export async function pullConfig(
  deps: SyncDeps,
  options: { kinds?: readonly ConfigFileKind[]; force?: boolean } = {},
): Promise<SyncResult<PullAction>> {
  const kinds = options.kinds ?? ALL_KINDS;
  const state = stateFor(await readSyncState(deps), deps.bucket);
  const files: SyncFileResult<PullAction>[] = [];
  const syncedAt = deps.now().toISOString();

  for (const kind of kinds) {
    const { path } = configFiles[kind];
    const remote = await deps.objects.get(configKey(kind));
    if (remote === null) {
      files.push({ kind, path, action: "no_remote" });
      continue;
    }
    const local = await deps.readFile(path);
    const record = { etag: remote.etag, localHash: localHash(remote.body), syncedAt };
    if (local === remote.body) {
      state.files[kind] = record;
      files.push({ kind, path, action: "unchanged" });
      continue;
    }
    const last = state.files[kind];
    const localEdited = local !== null && localHash(local) !== last?.localHash;
    if (localEdited && options.force !== true) {
      files.push({
        kind,
        path,
        action: "conflict",
        detail: "the local file has edits since the last sync: push them, or --force to discard",
      });
      continue;
    }
    await deps.writeFile(path, remote.body);
    state.files[kind] = record;
    files.push({ kind, path, action: "downloaded" });
  }
  await writeSyncState(deps, state);
  return { ok: files.every((f) => f.action !== "conflict"), files };
}

export function renderSyncResult<A extends string>(result: SyncResult<A>): string {
  const width = Math.max(...result.files.map((f) => f.path.length));
  return result.files
    .map(
      (f) => `${f.path.padEnd(width)}  ${f.action}${f.detail === undefined ? "" : `: ${f.detail}`}`,
    )
    .join("\n");
}
