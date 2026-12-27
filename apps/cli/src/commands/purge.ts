import { JobId, splitJobId } from "@job-agent/core";
import { createStore, jobPrefix, purgeJob, type Store } from "@job-agent/store";
import { defineCommand } from "citty";
import { cloudFormationOutput, resolveBucket, resolveTable, withAwsHelp } from "../aws.ts";
import { confirm } from "../confirm.ts";
import { withErrors } from "../run.ts";

export interface PurgePreview {
  jobId: JobId;
  title: string | null;
  status: string | null;
  objectCount: number;
}

/** What `ja purge` is about to remove, so the confirmation names it. */
export async function previewPurge(store: Store, jobId: JobId): Promise<PurgePreview> {
  const [job, application, objects] = await Promise.all([
    store.jobs.get(jobId),
    store.applications.get(jobId),
    store.objects.list(`${jobPrefix(splitJobId(jobId))}/`),
  ]);
  return {
    jobId,
    title: job?.title ?? null,
    status: application?.status ?? null,
    objectCount: objects.length,
  };
}

export function renderPreview(preview: PurgePreview): string {
  const what = preview.title === null ? "no job record" : `"${preview.title}"`;
  const status = preview.status === null ? "no application" : `application ${preview.status}`;
  return `${preview.jobId}: ${what}, ${status}, ${preview.objectCount} object(s) in S3`;
}

export const purge = defineCommand({
  meta: {
    name: "purge",
    description:
      "Delete one job and everything about it: its S3 prefix and every table item (docs/security.md#data-retention)",
  },
  args: {
    jobId: {
      type: "positional",
      description: "The job id, e.g. greenhouse:acme:4012345",
      required: true,
    },
    yes: { type: "boolean", description: "Don't ask for confirmation" },
    table: {
      type: "string",
      description: "Table name (default: $JA_TABLE or the JobAgentData stack output)",
    },
    bucket: {
      type: "string",
      description: "Artifacts bucket (default: $JA_BUCKET or the stack output)",
    },
  },
  run({ args }) {
    return withErrors(async () => {
      const jobId = JobId.parse(args.jobId);
      const store = await withAwsHelp(async () => {
        const lookup = cloudFormationOutput();
        const [tableName, bucket] = await Promise.all([
          resolveTable(args.table, process.env, lookup),
          resolveBucket(args.bucket, process.env, lookup),
        ]);
        return createStore({ tableName, bucket, region: process.env.AWS_REGION });
      });
      const preview = await withAwsHelp(() => previewPurge(store, jobId));
      console.log(renderPreview(preview));
      if (preview.title === null && preview.status === null && preview.objectCount === 0) {
        console.log("nothing to delete");
        return;
      }
      if (!args.yes && !(await confirm("Delete all of it? This cannot be undone."))) {
        console.log("cancelled");
        process.exitCode = 1;
        return;
      }
      const result = await purgeJob(store, jobId);
      console.log(`deleted ${result.objects.length} object(s) and ${result.items} item(s)`);
    });
  },
});
