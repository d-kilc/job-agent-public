import { readFile, readdir } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { Job, formatIssues } from "@job-agent/core";
import { z } from "zod";

export const DISCOVERY_DIR = join(".local", "discovery");

const DiscoveryFile = z.object({ jobs: z.array(Job) });

/** The newest `.local/discovery/*.json` by name (names are timestamps), or null when there is none. */
export async function latestDiscoveryFile(root: string): Promise<string | null> {
  let names: string[];
  try {
    names = await readdir(join(root, DISCOVERY_DIR));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  const latest = names
    .filter((n) => n.endsWith(".json"))
    .sort()
    .at(-1);
  return latest === undefined ? null : join(root, DISCOVERY_DIR, latest);
}

/** Resolves `--from` (relative to the repo root) or falls back to the latest discovery file. */
export async function resolveDiscoveryFile(
  root: string,
  from: string | undefined,
): Promise<string> {
  if (from !== undefined) return isAbsolute(from) ? from : join(root, from);
  const latest = await latestDiscoveryFile(root);
  if (latest === null) {
    throw new Error(`no discovery files in ${DISCOVERY_DIR}; run \`ja discover\` first`);
  }
  return latest;
}

/** Reads the jobs out of a discovery file, validating every posting against the `Job` schema. */
export async function readDiscoveryJobs(file: string): Promise<Job[]> {
  const parsed = DiscoveryFile.safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!parsed.success) {
    throw new Error(
      `${basename(file)} is not a discovery file:\n  ${formatIssues(parsed.error).slice(0, 5).join("\n  ")}`,
    );
  }
  return parsed.data.jobs;
}
