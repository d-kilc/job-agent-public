import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireRunLock } from "./lock.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "runner-lock-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("acquireRunLock", () => {
  it("lets one run in at a time, and frees the lock on release", async () => {
    const path = join(dir, "run.lock");
    const release = await acquireRunLock(path, () => true);
    expect(release).not.toBeNull();
    expect(await readFile(path, "utf8")).toBe(String(process.pid));
    expect(await acquireRunLock(path, () => true)).toBeNull();
    await release?.();
    expect(await acquireRunLock(path, () => true)).not.toBeNull();
  });

  it("takes over a lock left by a process that is gone", async () => {
    const path = join(dir, "run.lock");
    await writeFile(path, "999999");
    expect(await acquireRunLock(path, () => false)).not.toBeNull();
  });
});
