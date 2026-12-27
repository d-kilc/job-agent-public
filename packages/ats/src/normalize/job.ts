import { Job, makeJobId, type Company, type DiscoveryAts } from "@job-agent/core";
import { contentHash } from "../hash.ts";

/** Everything an ATS normaliser works out; the shared builder adds ids, hash and timestamps. */
export type JobFields = Omit<
  Job,
  "id" | "ats" | "companyToken" | "companyName" | "contentHash" | "firstSeenAt" | "lastSeenAt"
>;

/** Completes a `Job` from ATS-specific fields and validates it, so every client's output passes the schema. */
export function buildJob(ats: DiscoveryAts, company: Company, fields: JobFields, now: Date): Job {
  const seenAt = now.toISOString();
  return Job.parse({
    ...fields,
    id: makeJobId(ats, company.token, fields.externalId),
    ats,
    companyToken: company.token.toLowerCase(),
    companyName: company.name,
    contentHash: contentHash(fields),
    firstSeenAt: seenAt,
    lastSeenAt: seenAt,
  });
}
