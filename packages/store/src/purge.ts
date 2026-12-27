import { splitJobId, type JobId } from "@job-agent/core";
import { attemptsPrefix, inboxRawKey, jobPrefix } from "./keys.ts";
import type { Store } from "./types.ts";

export interface PurgeResult {
  /** S3 keys removed under the job's prefix. */
  objects: string[];
  /** Table items removed: the job's partition and its emails. */
  items: number;
}

/**
 * Deletes a job and everything about it: the S3 prefix first (posting, documents, screenshots),
 * the raw copies of its linked emails, then every table item, the emails included
 * (docs/security.md#data-retention). Not transactional; running it twice
 * is safe and the second run removes whatever the first left.
 */
export async function purgeJob(
  store: Pick<Store, "jobs" | "objects" | "inbox">,
  jobId: JobId,
): Promise<PurgeResult> {
  const ref = splitJobId(jobId);
  const emails = await store.inbox.listForJob(jobId);
  const objects = [
    ...(await store.objects.list(`${jobPrefix(ref)}/`)),
    ...(await store.objects.list(attemptsPrefix(ref))),
  ];
  for (const email of emails) {
    const raw = inboxRawKey(email.id);
    if ((await store.objects.head(raw)) !== null) objects.push(raw);
  }
  for (const key of objects) await store.objects.delete(key);
  for (const email of emails) await store.inbox.delete(email.id);
  const items = (await store.jobs.purge(jobId)) + emails.length;
  return { objects, items };
}
