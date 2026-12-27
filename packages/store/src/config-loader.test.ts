import { describe, expect, it } from "vitest";
import { ConfigInvalidError, ConfigMissingError, createConfigLoader } from "./config-loader.ts";
import { configKey } from "./keys.ts";
import { createMemoryObjectStore } from "./memory.ts";

const COMPANIES_YAML = `version: 1
companies:
  - name: Acme
    ats: greenhouse
    token: acme
  - name: Dormant
    ats: lever
    token: dormant
    enabled: false
`;

describe("config loader", () => {
  it("validates, caches for the TTL, then reloads", async () => {
    const objects = createMemoryObjectStore();
    await objects.put(configKey("companies"), COMPANIES_YAML);
    let now = new Date("2026-12-15T12:00:00Z");
    const loader = createConfigLoader(objects, { ttlMs: 1000, now: () => now });

    const first = await loader.load("companies");
    expect(first.value.companies.map((c) => c.token)).toEqual(["acme", "dormant"]);

    await objects.put(configKey("companies"), COMPANIES_YAML.replace("Acme", "Beta"));
    expect((await loader.load("companies")).etag).toBe(first.etag);

    now = new Date(now.getTime() + 1001);
    const reloaded = await loader.load("companies");
    expect(reloaded.etag).not.toBe(first.etag);
    expect(reloaded.value.companies[0]?.name).toBe("Beta");
  });

  it("names a missing or invalid file", async () => {
    const objects = createMemoryObjectStore();
    const loader = createConfigLoader(objects);
    await expect(loader.load("preferences")).rejects.toBeInstanceOf(ConfigMissingError);
    await objects.put(configKey("preferences"), "version: 2\n");
    await expect(loader.load("preferences")).rejects.toBeInstanceOf(ConfigInvalidError);
  });
});
