import { toJobRecord, transition } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import {
  NOW,
  makeApplication,
  makeAttempt,
  makeEvaluation,
  makeFormQuestions,
  makeInboxEvent,
  makeJob,
  makeOpenQuestion,
  makeRevision,
  makeRun,
  makeVerificationCode,
} from "./__fixtures__/entities.ts";
import { PreconditionFailedError, type Store } from "./types.ts";

/**
 * The behaviour every `Store` must have. The memory store runs it in unit tests; the DynamoDB store
 * runs it against DynamoDB Local in the integration test, so the two can't drift apart.
 *
 * `fresh` must return an empty store (or one whose keys don't collide with earlier tests).
 */
export function storeContract(fresh: () => Promise<Store> | Store): void {
  describe("jobs", () => {
    it("creates a job once: a repeated run is a no-op, not a duplicate", async () => {
      const store = await fresh();
      const job = makeJob();
      expect(await store.jobs.create(job)).toBe(true);
      expect(await store.jobs.create({ ...job, title: "Changed" })).toBe(false);
      const stored = await store.jobs.get(job.id);
      expect(stored).toEqual(toJobRecord(job));
      expect(stored).not.toHaveProperty("descriptionText");
    });

    it("returns null for an unknown job", async () => {
      const store = await fresh();
      expect(await store.jobs.get("greenhouse:acme:404")).toBeNull();
    });

    it("refreshes lastSeenAt and contentHash and resets misses when seen again", async () => {
      const store = await fresh();
      const job = makeJob();
      await store.jobs.create(job);
      expect(await store.jobs.recordMiss(job.id)).toBe(1);
      expect(await store.jobs.recordMiss(job.id)).toBe(2);
      await store.jobs.markSeen(job.id, { lastSeenAt: "2026-12-15T00:00:00Z", contentHash: "h2" });
      const stored = await store.jobs.get(job.id);
      expect(stored).toMatchObject({
        lastSeenAt: "2026-12-15T00:00:00Z",
        contentHash: "h2",
        missedRuns: 0,
      });
      // Seeing an unknown job never creates a half-filled item.
      await store.jobs.markSeen("greenhouse:acme:404", { lastSeenAt: "x", contentHash: "y" });
      expect(await store.jobs.get("greenhouse:acme:404")).toBeNull();
    });

    it("lists a board's jobs as summaries, oldest first, and batches summary lookups", async () => {
      const store = await fresh();
      const a = makeJob({ externalId: "1", firstSeenAt: "2026-12-02T00:00:00Z" });
      const b = makeJob({ externalId: "2", firstSeenAt: "2026-12-01T00:00:00Z" });
      const other = makeJob({ externalId: "3", companyToken: "beta" });
      const sameTokenOtherAts = makeJob({ externalId: "4", ats: "lever" });
      for (const job of [a, b, other, sameTokenOtherAts]) await store.jobs.create(job);

      const listed = await store.jobs.listByCompany("greenhouse", "ACME");
      expect(listed.map((j) => j.id)).toEqual([b.id, a.id]);
      expect(listed[0]).toEqual({
        id: b.id,
        companyToken: "acme",
        companyName: "Acme",
        title: "Senior Software Engineer",
        postedAt: "2026-12-01T00:00:00Z",
        firstSeenAt: "2026-12-01T00:00:00Z",
        lastSeenAt: "2026-12-10T00:00:00Z",
        contentHash: "hash-1",
        missedRuns: 0,
      });

      const summaries = await store.jobs.summaries([other.id, "greenhouse:acme:404", a.id]);
      expect(summaries.map((s) => s.id)).toEqual([other.id, a.id]);

      const records = await store.jobs.getMany([a.id, "greenhouse:acme:404", other.id]);
      expect(records.map((r) => r.id)).toEqual([a.id, other.id]);
      expect(records[0]).toEqual(toJobRecord(a));
    });

    it("purges every item in the job's partition and nothing else", async () => {
      const store = await fresh();
      const job = makeJob();
      const other = makeJob({ externalId: "2" });
      await store.jobs.create(job);
      await store.jobs.create(other);
      await store.applications.create(makeApplication({ jobId: job.id }));
      await store.applications.create(makeApplication({ jobId: other.id }));
      await store.evaluations.put(makeEvaluation(job.id));

      expect(await store.jobs.purge(job.id)).toBe(3);
      expect(await store.jobs.get(job.id)).toBeNull();
      expect(await store.applications.get(job.id)).toBeNull();
      expect(await store.evaluations.get(job.id)).toBeNull();
      expect(await store.jobs.get(other.id)).not.toBeNull();
      expect(await store.applications.get(other.id)).not.toBeNull();
      expect(await store.jobs.purge(job.id)).toBe(0);
    });
  });

  describe("applications", () => {
    it("creates one application per job", async () => {
      const store = await fresh();
      const app = makeApplication();
      expect(await store.applications.create(app)).toBe(true);
      expect(await store.applications.create(app)).toBe(false);
      expect(await store.applications.get(app.jobId)).toEqual(app);
    });

    it("saves only while the stored status is the expected one", async () => {
      const store = await fresh();
      const app = makeApplication();
      await store.applications.create(app);
      const filtered = transition(app, "filtered_out", {
        at: "2026-12-15T00:00:00Z",
        actor: "system",
      });

      expect(await store.applications.save(filtered, "scored")).toBe(false);
      expect(await store.applications.get(app.jobId)).toEqual(app);

      expect(await store.applications.save(filtered, "discovered")).toBe(true);
      expect(await store.applications.get(app.jobId)).toEqual(filtered);
      // A second worker holding the stale copy loses.
      expect(await store.applications.save(filtered, "discovered")).toBe(false);
    });

    it("claims only from approved, once, and takes a daily submission in the same step", async () => {
      const store = await fresh();
      const app = makeApplication({ status: "approved" });
      await store.applications.create(app);
      const claimed = {
        ...transition(app, "submitting", { at: "2026-12-15T00:00:00Z", actor: "runner" }),
        lease: {
          owner: "runner-1",
          expiresAt: "2026-12-15T00:15:00Z",
          attemptStartedAt: "2026-12-15T00:00:00Z",
        },
      };

      expect(await store.applications.claim(claimed, "2026-12-15", 1)).toBe("claimed");
      expect(await store.applications.get(app.jobId)).toEqual(claimed);
      expect(await store.counters.submissions("2026-12-15")).toBe(1);
      // A second runner holding the stale `approved` copy loses, and the counter stays put.
      expect(await store.applications.claim(claimed, "2026-12-15", 5)).toBe("lost");
      expect(await store.counters.submissions("2026-12-15")).toBe(1);

      // The cap refuses before anything is written.
      const other = makeApplication({ jobId: "greenhouse:acme:1002", status: "approved" });
      await store.applications.create(other);
      const otherClaimed = transition(other, "submitting", {
        at: "2026-12-15T00:01:00Z",
        actor: "runner",
      });
      expect(await store.applications.claim(otherClaimed, "2026-12-15", 1)).toBe("cap_reached");
      expect(await store.applications.get(other.jobId)).toEqual(other);
      expect(await store.counters.submissions("2026-12-15")).toBe(1);
      expect(await store.applications.claim(otherClaimed, "2026-12-15", 2)).toBe("claimed");
    });

    it("lists by status newest first with cursors, and since a timestamp", async () => {
      const store = await fresh();
      const apps = ["a", "b", "c"].map((suffix, i) =>
        makeApplication({
          jobId: `greenhouse:acme:${suffix}`,
          updatedAt: `2026-12-1${i}T00:00:00Z`,
        }),
      );
      for (const app of apps) await store.applications.create(app);
      await store.applications.create(
        makeApplication({ jobId: "greenhouse:acme:z", status: "skipped" }),
      );

      expect(await store.applications.countByStatus("discovered")).toBe(
        (await store.applications.listByStatus("discovered")).items.length,
      );
      expect(await store.applications.countByStatus("offer")).toBe(0);
      const page1 = await store.applications.listByStatus("discovered", { limit: 2 });
      expect(page1.items.map((a) => a.jobId)).toEqual(["greenhouse:acme:c", "greenhouse:acme:b"]);
      expect(page1.cursor).not.toBeNull();
      const page2 = await store.applications.listByStatus("discovered", {
        limit: 2,
        cursor: page1.cursor,
      });
      expect(page2.items.map((a) => a.jobId)).toEqual(["greenhouse:acme:a"]);
      expect(page2.cursor).toBeNull();

      const oldest = await store.applications.listByStatus("discovered", {
        ascending: true,
        limit: 1,
      });
      expect(oldest.items.map((a) => a.jobId)).toEqual(["greenhouse:acme:a"]);

      const recent = await store.applications.listByStatusSince(
        "discovered",
        "2026-12-11T00:00:00Z",
      );
      expect(recent.map((a) => a.jobId).sort()).toEqual(["greenhouse:acme:b", "greenhouse:acme:c"]);

      const many = await store.applications.getMany([
        "greenhouse:acme:b",
        "greenhouse:acme:404",
        "greenhouse:acme:z",
      ]);
      expect(many.map((a) => `${a.jobId}:${a.status}`)).toEqual([
        "greenhouse:acme:b:discovered",
        "greenhouse:acme:z:skipped",
      ]);
    });
  });

  describe("evaluations", () => {
    it("stores and reads back the evaluate record", async () => {
      const store = await fresh();
      const evaluation = makeEvaluation("greenhouse:acme:1001");
      expect(await store.evaluations.get(evaluation.jobId)).toBeNull();
      await store.evaluations.put(evaluation);
      expect(await store.evaluations.get(evaluation.jobId)).toEqual(evaluation);
    });
  });

  describe("revisions", () => {
    it("appends revisions once each and lists them in order", async () => {
      const store = await fresh();
      const jobId = "greenhouse:acme:1001";
      expect(await store.revisions.latest(jobId)).toBeNull();
      expect(await store.revisions.put(makeRevision(jobId, 1))).toBe(true);
      expect(
        await store.revisions.put(makeRevision(jobId, 2, { source: "user", basedOn: 1 })),
      ).toBe(true);
      expect(await store.revisions.put(makeRevision(jobId, 2))).toBe(false);
      expect((await store.revisions.list(jobId)).map((r) => r.rev)).toEqual([1, 2]);
      expect(await store.revisions.latest(jobId)).toEqual(
        makeRevision(jobId, 2, { source: "user", basedOn: 1 }),
      );
      expect(await store.revisions.get(jobId, 1)).toEqual(makeRevision(jobId, 1));
      expect(await store.revisions.get(jobId, 3)).toBeNull();
    });

    it("saves the application only while its revision counter is the expected one", async () => {
      const store = await fresh();
      const app = makeApplication();
      await store.applications.create(app);
      expect(await store.applications.save({ ...app, revisions: 1 }, "discovered", 0)).toBe(true);
      expect(await store.applications.save({ ...app, revisions: 1 }, "discovered", 0)).toBe(false);
      expect(await store.applications.save({ ...app, revisions: 2 }, "discovered", 1)).toBe(true);
      expect((await store.applications.get(app.jobId))?.revisions).toBe(2);
    });

    it("purges revisions and form questions with the job", async () => {
      const store = await fresh();
      const job = makeJob();
      await store.jobs.create(job);
      await store.revisions.put(makeRevision(job.id, 1));
      await store.formQuestions.put(makeFormQuestions(job.id));
      expect(await store.jobs.purge(job.id)).toBe(3);
      expect(await store.revisions.list(job.id)).toEqual([]);
      expect(await store.formQuestions.get(job.id)).toBeNull();
    });
  });

  describe("attempts", () => {
    it("keeps attempts per job in start order, replaces on finish, and purges with the job", async () => {
      const store = await fresh();
      const jobId = "greenhouse:acme:1001";
      await store.jobs.create(makeJob());
      const first = makeAttempt(jobId, "2026-12-15T10:00:00.000Z");
      const second = makeAttempt(jobId, "2026-12-15T11:00:00.000Z");
      await store.attempts.put(second);
      await store.attempts.put(first);
      expect(await store.attempts.list(jobId)).toEqual([first, second]);
      expect(await store.attempts.get(jobId, first.startedAt)).toEqual(first);
      expect(await store.attempts.get(jobId, "2026-12-15T12:00:00.000Z")).toBeNull();

      const finished = {
        ...first,
        finishedAt: "2026-12-15T10:05:00.000Z",
        outcome: "submitted" as const,
        evidence: "https://example.com/confirmation",
        artifacts: { beforeSubmit: "attempts/x/before-submit.png", afterSubmit: null, trace: null },
      };
      await store.attempts.put(finished);
      expect(await store.attempts.get(jobId, first.startedAt)).toEqual(finished);
      expect(await store.attempts.list("greenhouse:acme:1002")).toEqual([]);

      expect(await store.jobs.purge(jobId)).toBe(3);
      expect(await store.attempts.list(jobId)).toEqual([]);
    });
  });

  describe("inbox", () => {
    it("stores a message once, so a redelivered email is a no-op", async () => {
      const store = await fresh();
      const event = makeInboxEvent({ id: "dup" });
      expect(await store.inbox.put(event)).toBe(true);
      expect(await store.inbox.put({ ...event, subject: "Changed" })).toBe(false);
      expect(await store.inbox.get("dup")).toEqual(event);
      expect(await store.inbox.get("missing")).toBeNull();
    });

    it("lists by placement: a job's timeline oldest first, unmatched and dismissed newest first", async () => {
      const store = await fresh();
      const jobId = "greenhouse:inboxco:1";
      const later = makeInboxEvent({ id: "m2", jobId, receivedAt: "2026-12-15T13:00:00.000Z" });
      const earlier = makeInboxEvent({ id: "m1", jobId, receivedAt: "2026-12-15T12:00:00.000Z" });
      const loose = [1, 2, 3].map((n) =>
        makeInboxEvent({ id: `u${String(n)}`, receivedAt: `2026-12-1${String(n)}T00:00:00.000Z` }),
      );
      const dismissed = makeInboxEvent({ id: "d1", dismissedAt: "2026-12-15T00:00:00.000Z" });
      for (const e of [later, earlier, ...loose, dismissed]) await store.inbox.put(e);

      expect((await store.inbox.listForJob(jobId)).map((e) => e.id)).toEqual(["m1", "m2"]);
      const unmatched = await store.inbox.list("unmatched");
      expect(unmatched.map((e) => e.id).filter((id) => id.startsWith("u"))).toEqual([
        "u3",
        "u2",
        "u1",
      ]);
      expect((await store.inbox.list("unmatched", 1)).length).toBe(1);
      expect((await store.inbox.list("dismissed")).map((e) => e.id)).toContain("d1");
    });

    it("links an unmatched email once: the update is conditional on the placement", async () => {
      const store = await fresh();
      const event = makeInboxEvent({ id: "link-me" });
      await store.inbox.put(event);
      const linked = {
        ...event,
        jobId: "greenhouse:inboxco:2",
        matchedBy: "user" as const,
        linkedAt: "2026-12-15T12:30:00.000Z",
      };
      expect(await store.inbox.update(linked, "unmatched")).toBe(true);
      expect(
        await store.inbox.update({ ...linked, jobId: "greenhouse:inboxco:3" }, "unmatched"),
      ).toBe(false);
      expect(await store.inbox.get("link-me")).toEqual(linked);
      expect((await store.inbox.listForJob("greenhouse:inboxco:2")).map((e) => e.id)).toEqual([
        "link-me",
      ]);
      expect((await store.inbox.list("unmatched")).map((e) => e.id)).not.toContain("link-me");
      expect(await store.inbox.update(makeInboxEvent({ id: "nobody" }), "unmatched")).toBe(false);

      await store.inbox.delete("link-me");
      expect(await store.inbox.get("link-me")).toBeNull();
    });
  });

  describe("verification codes", () => {
    it("lists unexpired codes since a time, newest first; a repeated put is idempotent", async () => {
      const store = await fresh();
      const old = makeVerificationCode({ messageId: "c0", receivedAt: "2026-12-15T11:00:00.000Z" });
      const a = makeVerificationCode({ messageId: "c1", receivedAt: "2026-12-15T11:58:00.000Z" });
      const b = makeVerificationCode({
        messageId: "c2",
        receivedAt: "2026-12-15T11:59:00.000Z",
        code: "998877",
      });
      for (const c of [old, a, b, b]) await store.codes.put(c);
      const now = new Date("2026-12-15T12:00:00.000Z");
      const since = await store.codes.listSince("2026-12-15T11:30:00.000Z", now);
      expect(since).toEqual([b, a]);
      // The 15-minute expiry holds even before DynamoDB's TTL sweep deletes the item.
      expect(
        await store.codes.listSince(
          "2026-12-15T11:30:00.000Z",
          new Date("2026-12-15T12:13:00.000Z"),
        ),
      ).toEqual([b]);
      expect(await store.codes.listSince("2026-12-15T10:00:00.000Z", now)).not.toContainEqual(old);
    });
  });

  describe("runner", () => {
    it("starts empty and merges updates", async () => {
      const store = await fresh();
      expect(await store.runner.get()).toEqual({
        lastHeartbeatAt: null,
        lastClaimAt: null,
        runnerVersion: null,
      });
      await store.runner.update({
        lastHeartbeatAt: "2026-12-15T12:00:00Z",
        runnerVersion: "0.0.0",
      });
      const state = await store.runner.update({ lastClaimAt: "2026-12-15T12:01:00Z" });
      expect(state).toEqual({
        lastHeartbeatAt: "2026-12-15T12:00:00Z",
        lastClaimAt: "2026-12-15T12:01:00Z",
        runnerVersion: "0.0.0",
      });
      expect(await store.runner.get()).toEqual(state);
    });
  });

  describe("form questions", () => {
    it("stores the normalised questions per job", async () => {
      const store = await fresh();
      const questions = makeFormQuestions("greenhouse:acme:1001");
      expect(await store.formQuestions.get(questions.jobId)).toBeNull();
      await store.formQuestions.put(questions);
      expect(await store.formQuestions.get(questions.jobId)).toEqual(questions);
    });
  });

  describe("open questions", () => {
    it("asks once, attaches later jobs, lists by status and records the answer", async () => {
      const store = await fresh();
      const first = makeOpenQuestion("greenhouse:acme:1");
      expect(await store.openQuestions.ask(first)).toEqual(first);
      const again = await store.openQuestions.ask({
        ...first,
        jobIds: ["greenhouse:acme:2", "greenhouse:acme:1"],
        createdAt: "2026-12-16T00:00:00Z",
      });
      expect(again.jobIds).toEqual(["greenhouse:acme:1", "greenhouse:acme:2"]);
      expect(again.createdAt).toBe(first.createdAt);
      const other = makeOpenQuestion("greenhouse:acme:3", {
        id: "other",
        label: "Notice period",
        kind: "text",
        createdAt: "2026-12-14T00:00:00Z",
      });
      await store.openQuestions.ask(other);
      expect((await store.openQuestions.listByStatus("open")).map((q) => q.id)).toEqual([
        other.id,
        first.id,
      ]);

      const answered = await store.openQuestions.markAnswered(
        first.id,
        "q-answer",
        "2026-12-17T00:00:00Z",
      );
      expect(answered).toMatchObject({
        status: "answered",
        answerId: "q-answer",
        answeredAt: "2026-12-17T00:00:00Z",
        jobIds: ["greenhouse:acme:1", "greenhouse:acme:2"],
      });
      expect((await store.openQuestions.listByStatus("open")).map((q) => q.id)).toEqual([other.id]);
      expect((await store.openQuestions.listByStatus("answered")).map((q) => q.id)).toEqual([
        first.id,
      ]);
      expect(await store.openQuestions.markAnswered("missing", "x", NOW.toISOString())).toBeNull();
    });
  });

  describe("runs", () => {
    it("keeps runs by day and finds the latest across today and yesterday", async () => {
      const store = await fresh();
      expect(await store.runs.latest(NOW)).toBeNull();
      await store.runs.put(makeRun("2026-12-14T18:00:00Z"));
      expect((await store.runs.latest(NOW))?.startedAt).toBe("2026-12-14T18:00:00Z");
      await store.runs.put(makeRun("2026-12-15T00:00:00Z"));
      await store.runs.put(makeRun("2026-12-15T06:00:00Z"));
      expect((await store.runs.latest(NOW))?.startedAt).toBe("2026-12-15T06:00:00Z");
      expect((await store.runs.listForDay("2026-12-15")).map((r) => r.startedAt)).toEqual([
        "2026-12-15T00:00:00Z",
        "2026-12-15T06:00:00Z",
      ]);
    });
  });

  describe("flags", () => {
    it("defaults to pipeline on and submissions off, and patches", async () => {
      const store = await fresh();
      expect(await store.flags.get()).toEqual({
        pipelineEnabled: true,
        submissionsEnabled: false,
        updatedAt: null,
      });
      await store.flags.set({ pipelineEnabled: false }, NOW);
      expect(await store.flags.get()).toEqual({
        pipelineEnabled: false,
        submissionsEnabled: false,
        updatedAt: NOW.toISOString(),
      });
    });
  });

  describe("counters", () => {
    it("adds LLM spend atomically per day", async () => {
      const store = await fresh();
      expect(await store.counters.llmSpend("2026-12-15")).toEqual({
        day: "2026-12-15",
        costUsd: 0,
        calls: 0,
      });
      await store.counters.addLlmSpend("2026-12-15", 0.25, 1);
      const total = await store.counters.addLlmSpend("2026-12-15", 0.5, 2);
      expect(total).toEqual({ day: "2026-12-15", costUsd: 0.75, calls: 3 });
      expect(await store.counters.llmSpend("2026-12-16")).toMatchObject({ costUsd: 0 });
    });

    it("never hands out more submissions than the daily cap", async () => {
      const store = await fresh();
      const results = await Promise.all(
        Array.from({ length: 5 }, () => store.counters.reserveSubmission("2026-12-15", 2)),
      );
      expect(results.filter(Boolean)).toHaveLength(2);
      expect(await store.counters.submissions("2026-12-15")).toBe(2);
    });

    it("counts a company's submissions since a date", async () => {
      const store = await fresh();
      await store.counters.recordCompanySubmission(
        "greenhouse",
        "acme",
        "greenhouse:acme:1",
        "2026-11-01T00:00:00Z",
      );
      await store.counters.recordCompanySubmission(
        "greenhouse",
        "acme",
        "greenhouse:acme:2",
        "2026-12-01T00:00:00Z",
      );
      await store.counters.recordCompanySubmission(
        "greenhouse",
        "beta",
        "greenhouse:beta:3",
        "2026-12-01T00:00:00Z",
      );
      expect(
        await store.counters.companySubmissionsSince("greenhouse", "Acme", "2026-11-15T00:00:00Z"),
      ).toBe(1);
      expect(
        await store.counters.companySubmissionsSince("greenhouse", "acme", "2026-01-01T00:00:00Z"),
      ).toBe(2);
    });
  });

  describe("objects", () => {
    it("writes, reads and refuses stale conditional writes", async () => {
      const store = await fresh();
      expect(await store.objects.get("config/x.yaml")).toBeNull();
      expect(await store.objects.head("config/x.yaml")).toBeNull();

      const first = await store.objects.put("config/x.yaml", "a: 1\n", { ifNoneMatch: "*" });
      expect(first.etag).not.toBe("");
      expect(await store.objects.get("config/x.yaml")).toEqual({
        body: "a: 1\n",
        etag: first.etag,
      });
      expect(await store.objects.head("config/x.yaml")).toEqual({ etag: first.etag });

      await expect(
        store.objects.put("config/x.yaml", "b: 2\n", { ifNoneMatch: "*" }),
      ).rejects.toBeInstanceOf(PreconditionFailedError);
      await expect(
        store.objects.put("config/x.yaml", "b: 2\n", { ifMatch: '"stale"' }),
      ).rejects.toBeInstanceOf(PreconditionFailedError);

      const second = await store.objects.put("config/x.yaml", "b: 2\n", { ifMatch: first.etag });
      expect(second.etag).not.toBe(first.etag);
      expect((await store.objects.get("config/x.yaml"))?.body).toBe("b: 2\n");
    });

    it("stores binary objects beside text ones", async () => {
      const store = await fresh();
      const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);
      await store.objects.putBytes("jobs/x/rev-1/resume.pdf", bytes, "application/pdf");
      expect(await store.objects.getBytes("jobs/x/rev-1/resume.pdf")).toEqual(bytes);
      expect(await store.objects.getBytes("jobs/x/missing.pdf")).toBeNull();
      expect(await store.objects.list("jobs/x/")).toEqual(["jobs/x/rev-1/resume.pdf"]);
      await store.objects.delete("jobs/x/rev-1/resume.pdf");
      expect(await store.objects.getBytes("jobs/x/rev-1/resume.pdf")).toBeNull();
    });

    it("lists a prefix in key order and deletes without complaint", async () => {
      const store = await fresh();
      await store.objects.put("jobs/greenhouse/acme/1/rev-1/resume.pdf", "pdf");
      await store.objects.put("jobs/greenhouse/acme/1/posting.json", "{}");
      await store.objects.put("jobs/greenhouse/acme/10/posting.json", "{}");
      await store.objects.put("config/profile.yaml", "x");

      expect(await store.objects.list("jobs/greenhouse/acme/1/")).toEqual([
        "jobs/greenhouse/acme/1/posting.json",
        "jobs/greenhouse/acme/1/rev-1/resume.pdf",
      ]);
      await store.objects.delete("jobs/greenhouse/acme/1/posting.json");
      await store.objects.delete("jobs/greenhouse/acme/1/missing.json");
      expect(await store.objects.list("jobs/greenhouse/acme/1/")).toEqual([
        "jobs/greenhouse/acme/1/rev-1/resume.pdf",
      ]);
      expect(await store.objects.list("nothing/")).toEqual([]);
    });
  });
}
