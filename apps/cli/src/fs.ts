import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { findRepoRoot } from "./root.ts";

/** Reads a UTF-8 file under `root`, or returns null when it doesn't exist. Other errors propagate. */
export function repoFileReader(root: string): (relativePath: string) => Promise<string | null> {
  return async (relativePath) => {
    try {
      return await readFile(join(root, relativePath), "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
  };
}

/** The repo root for this invocation: `JA_ROOT` if set, otherwise found by walking up from cwd. */
export function resolveRepoRoot(explicit?: string): string {
  const fromEnv = process.env.JA_ROOT?.trim();
  const root =
    explicit ??
    (fromEnv === undefined || fromEnv === "" ? undefined : fromEnv) ??
    findRepoRoot(process.cwd(), existsSync);
  if (root === undefined) {
    throw new Error(
      "Not inside the job-agent repository. Run ja from the repo, or set JA_ROOT or --root.",
    );
  }
  return root;
}
