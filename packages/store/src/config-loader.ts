import { parseConfigFile, type ConfigFile, type ConfigFileKind } from "@job-agent/core";
import { configKey } from "./keys.ts";
import type { ObjectStore } from "./types.ts";

export interface LoadedConfig<K extends ConfigFileKind> {
  value: ConfigFile[K];
  /** The S3 ETag, so callers can tell whether a cached derivative is still valid. */
  etag: string;
}

export interface ConfigLoader {
  load<K extends ConfigFileKind>(kind: K): Promise<LoadedConfig<K>>;
}

export class ConfigMissingError extends Error {
  constructor(kind: ConfigFileKind) {
    super(`config/${kind} is missing from the bucket: run \`pnpm ja config push\``);
    this.name = "ConfigMissingError";
  }
}

export class ConfigInvalidError extends Error {
  constructor(kind: ConfigFileKind, issues: readonly string[]) {
    super(`config/${kind} in the bucket is invalid:\n  ${issues.join("\n  ")}`);
    this.name = "ConfigInvalidError";
  }
}

/** Stages read config from S3 and keep it per container for a few minutes (docs/pipeline.md#1-config-sync-manual). */
export const CONFIG_TTL_MS = 5 * 60 * 1000;

/** Validated config files from the bucket, cached per Lambda container. */
export function createConfigLoader(
  objects: ObjectStore,
  options: { ttlMs?: number; now?: () => Date } = {},
): ConfigLoader {
  const ttl = options.ttlMs ?? CONFIG_TTL_MS;
  const now = options.now ?? (() => new Date());
  const cache = new Map<ConfigFileKind, { loaded: LoadedConfig<ConfigFileKind>; at: number }>();

  return {
    async load<K extends ConfigFileKind>(kind: K): Promise<LoadedConfig<K>> {
      const hit = cache.get(kind);
      if (hit && now().getTime() - hit.at < ttl) return hit.loaded as LoadedConfig<K>;
      const object = await objects.get(configKey(kind));
      if (object === null) throw new ConfigMissingError(kind);
      const parsed = parseConfigFile(kind, object.body);
      if (!parsed.ok) throw new ConfigInvalidError(kind, parsed.issues);
      const loaded: LoadedConfig<K> = { value: parsed.value, etag: object.etag };
      cache.set(kind, { loaded, at: now().getTime() });
      return loaded;
    },
  };
}
