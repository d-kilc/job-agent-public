import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Architecture,
  Code,
  LayerVersion,
  Runtime,
  type ILayerVersion,
} from "aws-cdk-lib/aws-lambda";
import type { Construct } from "constructs";
import { TYPST_RELEASE } from "@job-agent/documents";
import { REPO_ROOT } from "./lambda.ts";

/** Where `ensureTypstLayer` builds the layer: `bin/typst` plus a version marker (gitignored). */
export const TYPST_LAYER_DIR = join(REPO_ROOT, ".local/layers/typst");

const RELEASE_URL = `https://github.com/typst/typst/releases/download/v${TYPST_RELEASE.version}/${TYPST_RELEASE.linuxArm64.asset}`;
const VERSION_MARKER = ".version";

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

/**
 * Builds the Typst Lambda layer directory from the pinned release (D-025): downloads the Linux
 * arm64 archive, verifies its sha256 against `TYPST_RELEASE`, and unpacks `bin/typst`. A directory
 * already holding the pinned version is reused, so synth only downloads once per version; the
 * marker records the unpacked binary's own digest, and a binary that no longer matches it is
 * rebuilt rather than shipped. Needs `curl` and `tar` with xz support (macOS and the CI runners).
 */
export function ensureTypstLayer(dir: string = TYPST_LAYER_DIR): string {
  const binary = join(dir, "bin/typst");
  const marker = join(dir, VERSION_MARKER);
  if (existsSync(binary) && existsSync(marker)) {
    const [version, digest] = readFileSync(marker, "utf8").trim().split(" ");
    if (version === TYPST_RELEASE.version && digest === sha256(binary)) return dir;
  }

  const work = mkdtempSync(join(tmpdir(), "job-agent-typst-"));
  try {
    const archive = join(work, TYPST_RELEASE.linuxArm64.asset);
    execFileSync("curl", ["-fsSL", "--retry", "3", "-o", archive, RELEASE_URL], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    const digest = sha256(archive);
    if (digest !== TYPST_RELEASE.linuxArm64.sha256) {
      throw new Error(
        `typst ${TYPST_RELEASE.version} archive checksum mismatch: expected ${TYPST_RELEASE.linuxArm64.sha256}, got ${digest}`,
      );
    }
    execFileSync("tar", ["-xJf", archive, "-C", work], { stdio: ["ignore", "ignore", "inherit"] });
    const extracted = join(work, TYPST_RELEASE.linuxArm64.asset.replace(/\.tar\.xz$/, ""), "typst");
    if (!existsSync(extracted)) throw new Error(`typst archive did not contain ${extracted}`);

    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, "bin"), { recursive: true });
    copyFileSync(extracted, binary);
    chmodSync(binary, 0o755);
    writeFileSync(marker, `${TYPST_RELEASE.version} ${sha256(binary)}\n`);
    return dir;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * The layer that puts `typst` at `/opt/bin/typst` for the tailor and api functions. One per stack
 * (a layer cannot be shared across stacks without an export); the asset hash dedupes the upload.
 */
export function typstLayer(scope: Construct, layerDir: string): ILayerVersion {
  if (!existsSync(join(layerDir, "bin/typst"))) {
    throw new Error(`${layerDir} has no bin/typst: run ensureTypstLayer() (bin/app.ts does) first`);
  }
  return new LayerVersion(scope, "TypstLayer", {
    description: `Typst ${TYPST_RELEASE.version} (Linux arm64) at /opt/bin/typst`,
    code: Code.fromAsset(layerDir),
    compatibleArchitectures: [Architecture.ARM_64],
    compatibleRuntimes: [Runtime.NODEJS_26_X],
  });
}
