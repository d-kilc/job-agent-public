import { accessSync, constants, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * The Typst release the project pins (docs/documents.md#rendering-with-typst). The Lambda
 * layer is built from the Linux arm64 archive and CI installs the x86_64 one; both checksums
 * are verified before unpacking. Typst publishes no checksum file: these digests were computed
 * from two independent downloads of the GitHub release assets on 2026-12-16, so they guard
 * against a changed asset from then on (trust on first use).
 */
export const TYPST_RELEASE = {
  version: "0.15.1",
  linuxArm64: {
    asset: "typst-aarch64-unknown-linux-musl.tar.xz",
    sha256: "5aa8d74a3d906e60ea12a66ac2f37f8eef1b14cbad7182a745e393a10c23dcee",
  },
  linuxX64: {
    asset: "typst-x86_64-unknown-linux-musl.tar.xz",
    sha256: "a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c",
  },
} as const;

/** Where the Lambda layer puts the binary. */
export const LAYER_TYPST_PATH = "/opt/bin/typst";

export interface FindTypstOptions {
  /** An explicit path wins (for example `ja render --typst <path>`). */
  explicit?: string | null;
  env?: Readonly<Record<string, string | undefined>>;
  /** Where to start looking for the repository's `.local/tools/typst`. */
  cwd?: string;
  isExecutable?: (path: string) => boolean;
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Walks up from `cwd` to the pnpm workspace root, or null when not inside the repository. */
export function findRepoRoot(cwd: string): string | null {
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Finds the `typst` binary: explicit path, then `TYPST_PATH`, the Lambda layer, the repository's
 * `.local/tools/typst`, then anything named `typst` on `PATH`. Null when there is none.
 */
export function findTypst(options: FindTypstOptions = {}): string | null {
  const env = options.env ?? process.env;
  const isExecutable = options.isExecutable ?? executable;
  const candidates: string[] = [];
  if (options.explicit !== undefined && options.explicit !== null && options.explicit !== "") {
    candidates.push(options.explicit);
  }
  if (env.TYPST_PATH !== undefined && env.TYPST_PATH !== "") candidates.push(env.TYPST_PATH);
  candidates.push(LAYER_TYPST_PATH);
  const root = findRepoRoot(options.cwd ?? process.cwd());
  if (root !== null) candidates.push(join(root, ".local", "tools", "typst"));
  for (const dir of (env.PATH ?? "").split(":")) {
    if (dir !== "") candidates.push(join(dir, "typst"));
  }
  return candidates.find((c) => isExecutable(c)) ?? null;
}

export class TypstNotFoundError extends Error {
  constructor() {
    super(
      "typst binary not found: set TYPST_PATH, put it at .local/tools/typst, or install it on PATH (docs/documents.md)",
    );
    this.name = "TypstNotFoundError";
  }
}
