import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import { ConfigFileKind } from "@job-agent/core";
import { createS3ObjectStore } from "@job-agent/store";
import { defineCommand } from "citty";
import { cloudFormationOutput, resolveBucket, withAwsHelp } from "../aws.ts";
import { pullConfig, pushConfig, renderSyncResult, type SyncDeps } from "../config-sync.ts";
import { repoFileReader, resolveRepoRoot } from "../fs.ts";
import { withErrors } from "../run.ts";
import { renderReport, validateConfig } from "./config-validate.ts";

const rootArg = {
  root: {
    type: "string",
    description: "Repository root (default: found from the current directory, or $JA_ROOT)",
  },
} as const;

const syncArgs = {
  ...rootArg,
  bucket: {
    type: "string",
    description: "Artifacts bucket (default: $JA_BUCKET or the JobAgentData stack output)",
  },
  only: { type: "string", description: "One file: profile, preferences, answers or companies" },
  force: { type: "boolean", description: "Overwrite despite changes on the other side" },
} as const;

/** Parses `--only`, or every kind. */
export function parseKinds(only: string | undefined): readonly ConfigFileKind[] {
  if (only === undefined) return ConfigFileKind.options;
  const parsed = ConfigFileKind.safeParse(only);
  if (!parsed.success) {
    throw new Error(`--only must be one of ${ConfigFileKind.options.join(", ")}`);
  }
  return [parsed.data];
}

async function syncDeps(args: { root?: string; bucket?: string }): Promise<SyncDeps> {
  const root = resolveRepoRoot(args.root);
  const bucket = await withAwsHelp(() =>
    resolveBucket(args.bucket, process.env, cloudFormationOutput()),
  );
  return {
    objects: createS3ObjectStore({ bucket, client: new S3Client({}) }),
    bucket,
    readFile: repoFileReader(root),
    writeFile: async (relativePath, text) => {
      const file = join(root, relativePath);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, text);
    },
    now: () => new Date(),
  };
}

const validate = defineCommand({
  meta: {
    name: "validate",
    description: "Check profile/*.yaml and config/companies.yaml against their schemas",
  },
  args: rootArg,
  async run({ args }) {
    let root: string;
    try {
      root = resolveRepoRoot(args.root);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
      return;
    }
    const report = await validateConfig({ readFile: repoFileReader(root) });
    console.log(renderReport(report));
    if (!report.ok) process.exitCode = 1;
  },
});

const push = defineCommand({
  meta: {
    name: "push",
    description:
      "Validate the local config files and upload them to S3 config/, refusing to overwrite remote changes",
  },
  args: syncArgs,
  run({ args }) {
    return withErrors(async () => {
      const deps = await syncDeps(args);
      const result = await pushConfig(deps, { kinds: parseKinds(args.only), force: args.force });
      console.log(`bucket ${deps.bucket}`);
      console.log(renderSyncResult(result));
      if (!result.ok) process.exitCode = 1;
    });
  },
});

const pull = defineCommand({
  meta: {
    name: "pull",
    description: "Download the config files from S3 config/, keeping local edits unless --force",
  },
  args: syncArgs,
  run({ args }) {
    return withErrors(async () => {
      const deps = await syncDeps(args);
      const result = await pullConfig(deps, { kinds: parseKinds(args.only), force: args.force });
      console.log(`bucket ${deps.bucket}`);
      console.log(renderSyncResult(result));
      if (!result.ok) process.exitCode = 1;
    });
  },
});

export const config = defineCommand({
  meta: { name: "config", description: "Validate, push and pull the agent's configuration" },
  subCommands: { validate, push, pull },
});
