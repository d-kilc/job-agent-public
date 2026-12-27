import { Job, type JobId, type JobRecord } from "@job-agent/core";
import { postingKey, type Store } from "@job-agent/store";

export class PostingMissingError extends Error {
  readonly jobId: JobId;

  constructor(jobId: JobId) {
    super(`posting.json is missing for ${jobId}`);
    this.name = "PostingMissingError";
    this.jobId = jobId;
  }
}

/** Writes the full normalised `Job` as the posting object (docs/data-model.md#s3-layout-artifacts-bucket). */
export async function savePosting(store: Store, job: Job): Promise<void> {
  await store.objects.put(postingKey(job), JSON.stringify(job), {
    contentType: "application/json",
  });
}

/** The full `Job` for a stored record: the table item plus the descriptions kept in S3. */
export async function loadPosting(store: Store, record: JobRecord): Promise<Job> {
  const object = await store.objects.get(postingKey(record));
  if (object === null) throw new PostingMissingError(record.id);
  return Job.parse(JSON.parse(object.body));
}
