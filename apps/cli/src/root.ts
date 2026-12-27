import { dirname, join, resolve } from "node:path";

/** The file that marks the repository root. Config paths are resolved against it. */
export const ROOT_MARKER = "pnpm-workspace.yaml";

/**
 * Walks up from `start` until a directory contains the root marker. Pure apart from the injected
 * `exists`, so `ja` works from any directory inside the repo (pnpm runs filtered scripts in the
 * package directory, not the root).
 */
export function findRepoRoot(start: string, exists: (path: string) => boolean): string | undefined {
  let dir = resolve(start);
  for (;;) {
    if (exists(join(dir, ROOT_MARKER))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}
