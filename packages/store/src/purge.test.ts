import { describe, expect, it } from "vitest";
import { makeApplication, makeInboxEvent, makeJob } from "./__fixtures__/entities.ts";
import { inboxRawKey, postingKey } from "./keys.ts";
import { createMemoryStore } from "./memory.ts";
import { purgeJob } from "./purge.ts";

describe("purgeJob", () => {
  it("removes the job's objects and items and leaves its neighbours alone", async () => {
    const store = createMemoryStore();
    const job = makeJob({ externalId: "1" });
    const neighbour = makeJob({ externalId: "10" });
    for (const j of [job, neighbour]) {
      await store.jobs.create(j);
      await store.applications.create(makeApplication({ jobId: j.id }));
      await store.objects.put(postingKey(j), JSON.stringify(j));
    }
    await store.objects.put("jobs/greenhouse/acme/1/rev-1/resume.pdf", "pdf");
    await store.objects.put(
      "attempts/greenhouse/acme/1/2026-12-15T10:00:00.000Z/before-submit.png",
      "png",
    );
    await store.objects.put(
      "attempts/greenhouse/acme/10/2026-12-15T10:00:00.000Z/before-submit.png",
      "png",
    );

    await store.inbox.put(makeInboxEvent({ id: "mail-1", jobId: job.id, matchedBy: "job_link" }));
    await store.inbox.put(makeInboxEvent({ id: "mail-2", jobId: neighbour.id }));
    await store.objects.put(inboxRawKey("mail-1"), "raw");
    await store.objects.put(inboxRawKey("mail-2"), "raw");

    const result = await purgeJob(store, job.id);
    expect(result).toEqual({
      objects: [
        "jobs/greenhouse/acme/1/posting.json",
        "jobs/greenhouse/acme/1/rev-1/resume.pdf",
        "attempts/greenhouse/acme/1/2026-12-15T10:00:00.000Z/before-submit.png",
        "inbox/raw/mail-1",
      ],
      items: 3,
    });
    expect(await store.inbox.get("mail-1")).toBeNull();
    expect(await store.inbox.get("mail-2")).not.toBeNull();
    expect(await store.objects.get(inboxRawKey("mail-2"))).not.toBeNull();
    expect(await store.jobs.get(job.id)).toBeNull();
    expect(await store.objects.get(postingKey(job))).toBeNull();
    expect(await store.jobs.get(neighbour.id)).not.toBeNull();
    expect(await store.objects.get(postingKey(neighbour))).not.toBeNull();

    expect(await purgeJob(store, job.id)).toEqual({ objects: [], items: 0 });
  });
});
