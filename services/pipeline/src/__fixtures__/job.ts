import { Job, type Application } from "@job-agent/core";
import { savePosting } from "@job-agent/pipeline";
import type { Store } from "@job-agent/store";

export const NOW = new Date("2026-12-15T12:00:00Z");

export function makeJob(overrides: Partial<Job> = {}): Job {
  return Job.parse({
    id: "greenhouse:acme:1001",
    ats: "greenhouse",
    companyToken: "acme",
    companyName: "Acme",
    externalId: "1001",
    title: "Senior Software Engineer",
    locations: ["Remote - US"],
    workplaceType: "remote",
    employmentType: "full_time",
    department: "Engineering",
    postingUrl: "https://boards.greenhouse.io/acme/jobs/1001",
    applyUrl: "https://boards.greenhouse.io/acme/jobs/1001#app",
    descriptionText: "Build payment systems in TypeScript.",
    descriptionHtml: "<p>Build payment systems in TypeScript.</p>",
    compensation: { min: 160000, max: 200000, currency: "USD", interval: "year", raw: null },
    postedAt: "2026-12-01T00:00:00Z",
    contentHash: "abc",
    firstSeenAt: "2026-12-10T00:00:00Z",
    lastSeenAt: "2026-12-10T00:00:00Z",
    ...overrides,
  });
}

/** A discovered job as the discover stage leaves it: record, posting and application. */
export async function seedDiscovered(store: Store, job: Job = makeJob()): Promise<Application> {
  await store.jobs.create(job);
  await savePosting(store, job);
  const app: Application = {
    jobId: job.id,
    status: "discovered",
    history: [],
    filterReasons: [],
    revisions: 0,
    approvedRevision: null,
    feedback: null,
    openQuestionIds: [],
    lease: null,
    fit: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
  await store.applications.create(app);
  return app;
}
