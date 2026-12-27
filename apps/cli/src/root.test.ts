import { describe, expect, it } from "vitest";
import { ROOT_MARKER, findRepoRoot } from "./root.ts";

describe("findRepoRoot", () => {
  const existing = new Set([`/repo/${ROOT_MARKER}`]);
  const exists = (path: string) => existing.has(path);

  it("returns the directory holding the marker when started there", () => {
    expect(findRepoRoot("/repo", exists)).toBe("/repo");
  });

  it("walks up from a nested package directory", () => {
    expect(findRepoRoot("/repo/apps/cli/src", exists)).toBe("/repo");
  });

  it("returns undefined outside the repo", () => {
    expect(findRepoRoot("/elsewhere/project", exists)).toBeUndefined();
  });
});
