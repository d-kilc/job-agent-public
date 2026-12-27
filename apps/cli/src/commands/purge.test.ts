import { createMemoryStore, jobPrefix } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { previewPurge, renderPreview } from "./purge.ts";

const JOB_ID = "greenhouse:acme:1001";

describe("previewPurge", () => {
  it("names the job, the application status and the object count", async () => {
    const store = createMemoryStore();
    await store.jobs.create({
      id: JOB_ID,
      ats: "greenhouse",
      companyToken: "acme",
      companyName: "Acme",
      externalId: "1001",
      title: "Senior Software Engineer",
      locations: ["Remote - US"],
      workplaceType: "remote",
      employmentType: "full_time",
      department: null,
      postingUrl: "https://boards.greenhouse.io/acme/jobs/1001",
      applyUrl: "https://boards.greenhouse.io/acme/jobs/1001#app",
      descriptionText: "Build things.",
      descriptionHtml: "<p>Build things.</p>",
      compensation: null,
      postedAt: null,
      contentHash: "h",
      firstSeenAt: "2026-12-10T00:00:00Z",
      lastSeenAt: "2026-12-10T00:00:00Z",
    });
    await store.applications.create({
      jobId: JOB_ID,
      status: "skipped",
      history: [],
      filterReasons: [],
      revisions: 0,
      approvedRevision: null,
      feedback: null,
      openQuestionIds: [],
      lease: null,
      fit: null,
      createdAt: "2026-12-10T00:00:00Z",
      updatedAt: "2026-12-10T00:00:00Z",
    });
    const prefix = jobPrefix({ ats: "greenhouse", companyToken: "acme", externalId: "1001" });
    await store.objects.put(`${prefix}/posting.json`, "{}");
    await store.objects.put(`${prefix}/evaluation.json`, "{}");

    const preview = await previewPurge(store, JOB_ID);
    expect(preview).toEqual({
      jobId: JOB_ID,
      title: "Senior Software Engineer",
      status: "skipped",
      objectCount: 2,
    });
    expect(renderPreview(preview)).toBe(
      'greenhouse:acme:1001: "Senior Software Engineer", application skipped, 2 object(s) in S3',
    );
  });

  it("says when there is nothing", async () => {
    const preview = await previewPurge(createMemoryStore(), JOB_ID);
    expect(preview).toEqual({ jobId: JOB_ID, title: null, status: null, objectCount: 0 });
    expect(renderPreview(preview)).toBe(
      "greenhouse:acme:1001: no job record, no application, 0 object(s) in S3",
    );
  });
});
