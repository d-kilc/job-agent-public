import { configKey, createMemoryObjectStore } from "@job-agent/store";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SYNC_STATE_FILE,
  SyncState,
  pullConfig,
  pushConfig,
  renderSyncResult,
  type SyncDeps,
} from "./config-sync.ts";

const ROOT = join(import.meta.dirname, "../../..");
const example = (name: string) =>
  readFileSync(join(ROOT, "profile", `${name}.example.yaml`), "utf8");
const companies = readFileSync(join(ROOT, "config", "companies.yaml"), "utf8");

/** A fake repo: the example files under their real names, plus whatever a test writes. */
function fakeRepo(initial: Record<string, string> = {}) {
  const files = new Map<string, string>(Object.entries(initial));
  const objects = createMemoryObjectStore();
  const deps: SyncDeps = {
    objects,
    bucket: "bucket-a",
    readFile: (path) => Promise.resolve(files.get(path) ?? null),
    writeFile: (path, text) => {
      files.set(path, text);
      return Promise.resolve();
    },
    now: () => new Date("2026-12-15T12:00:00Z"),
  };
  return { files, objects, deps };
}

const fullLocal = {
  "profile/profile.yaml": example("profile"),
  "profile/preferences.yaml": example("preferences"),
  "profile/answers.yaml": example("answers"),
  "config/companies.yaml": companies,
};

describe("ja config push", () => {
  it("validates, creates the remote files and records what it synced", async () => {
    const { files, objects, deps } = fakeRepo(fullLocal);
    const result = await pushConfig(deps);
    expect(result.ok).toBe(true);
    expect(result.files.map((f) => f.action)).toEqual(["created", "created", "created", "created"]);
    expect((await objects.get(configKey("companies")))?.body).toBe(companies);
    const state = SyncState.parse(JSON.parse(files.get(SYNC_STATE_FILE) ?? ""));
    expect(state.bucket).toBe("bucket-a");
    expect(Object.keys(state.files).sort()).toEqual([
      "answers",
      "companies",
      "preferences",
      "profile",
    ]);

    expect((await pushConfig(deps)).files.map((f) => f.action)).toEqual([
      "unchanged",
      "unchanged",
      "unchanged",
      "unchanged",
    ]);
  });

  it("uploads nothing while any file is invalid", async () => {
    const { objects, deps } = fakeRepo({
      ...fullLocal,
      "profile/preferences.yaml": "version: 2\n",
    });
    const result = await pushConfig(deps);
    expect(result.ok).toBe(false);
    expect(result.files.find((f) => f.kind === "preferences")).toMatchObject({ action: "invalid" });
    expect(await objects.get(configKey("companies"))).toBeNull();
  });

  it("reports a missing local file and pushes the rest", async () => {
    const { deps } = fakeRepo({ "config/companies.yaml": companies });
    const result = await pushConfig(deps);
    expect(result.ok).toBe(true);
    expect(result.files.map((f) => `${f.kind}:${f.action}`)).toEqual([
      "profile:missing",
      "preferences:missing",
      "answers:missing",
      "companies:created",
    ]);
  });

  it("refuses to overwrite a remote file that changed since the last sync, unless forced", async () => {
    const { files, objects, deps } = fakeRepo(fullLocal);
    await pushConfig(deps);
    // The web app saved a new answer in the cloud.
    await objects.put(configKey("answers"), `${example("answers")}# learned in the web app\n`);
    files.set("profile/answers.yaml", `${example("answers")}# edited locally\n`);

    const refused = await pushConfig(deps, { kinds: ["answers"] });
    expect(refused.ok).toBe(false);
    expect(refused.files[0]).toMatchObject({ action: "conflict" });
    expect((await objects.get(configKey("answers")))?.body).toContain("learned in the web app");

    const forced = await pushConfig(deps, { kinds: ["answers"], force: true });
    expect(forced.files[0]).toMatchObject({ action: "uploaded" });
    expect((await objects.get(configKey("answers")))?.body).toContain("edited locally");
  });

  it("refuses to overwrite a remote file it has never pulled", async () => {
    const { objects, deps } = fakeRepo({ "config/companies.yaml": companies });
    await objects.put(configKey("companies"), "version: 1\ncompanies: []\n");
    const result = await pushConfig(deps, { kinds: ["companies"] });
    expect(result.files[0]).toMatchObject({ action: "conflict" });
  });

  it("forgets its state when the bucket changes", async () => {
    const { deps, objects } = fakeRepo(fullLocal);
    await pushConfig(deps);
    const other = { ...deps, bucket: "bucket-b", objects: createMemoryObjectStore() };
    const result = await pushConfig(other, { kinds: ["companies"] });
    expect(result.files[0]).toMatchObject({ action: "created" });
    expect(await objects.get(configKey("companies"))).not.toBeNull();
  });
});

describe("ja config pull", () => {
  it("downloads remote files, skips absent ones, and is a no-op when equal", async () => {
    const { files, objects, deps } = fakeRepo();
    await objects.put(configKey("companies"), companies);
    const result = await pullConfig(deps);
    expect(result.ok).toBe(true);
    expect(result.files.map((f) => `${f.kind}:${f.action}`)).toEqual([
      "profile:no_remote",
      "preferences:no_remote",
      "answers:no_remote",
      "companies:downloaded",
    ]);
    expect(files.get("config/companies.yaml")).toBe(companies);
    expect((await pullConfig(deps, { kinds: ["companies"] })).files[0]).toMatchObject({
      action: "unchanged",
    });
  });

  it("keeps local edits made since the last sync, unless forced", async () => {
    const { files, objects, deps } = fakeRepo(fullLocal);
    await pushConfig(deps);
    await objects.put(
      configKey("preferences"),
      `${example("preferences")}# changed in the web app\n`,
    );
    files.set("profile/preferences.yaml", `${example("preferences")}# edited locally\n`);

    const refused = await pullConfig(deps, { kinds: ["preferences"] });
    expect(refused.files[0]).toMatchObject({ action: "conflict" });
    expect(files.get("profile/preferences.yaml")).toContain("edited locally");

    const forced = await pullConfig(deps, { kinds: ["preferences"], force: true });
    expect(forced.files[0]).toMatchObject({ action: "downloaded" });
    expect(files.get("profile/preferences.yaml")).toContain("changed in the web app");
  });

  it("renders one line per file", () => {
    expect(
      renderSyncResult({
        ok: false,
        files: [
          { kind: "profile", path: "profile/profile.yaml", action: "uploaded" },
          {
            kind: "answers",
            path: "profile/answers.yaml",
            action: "conflict",
            detail: "pull first",
          },
        ],
      }),
    ).toBe("profile/profile.yaml  uploaded\nprofile/answers.yaml  conflict: pull first");
  });
});
