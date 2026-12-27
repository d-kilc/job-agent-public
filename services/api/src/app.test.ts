import {
  AnswerQuestionResponse,
  ApplicationCountsResponse,
  ApplicationDetail,
  ApplicationResponse,
  ApplicationsResponse,
  ArtifactUrlResponse,
  ClaimResponse,
  FlagsResponse,
  HeartbeatResponse,
  InboxEventResponse,
  InboxResponse,
  JobsResponse,
  PreferencesResponse,
  ProfileResponse,
  QuestionsResponse,
  RevisionResponse,
  RunnerResultResponse,
  RunnerStatusResponse,
  Settings,
  VerificationCodeResponse,
  parseConfigFile,
  parseSearchPreferences,
} from "@job-agent/core";
import { configKey, createConfigLoader, createMemoryStore, type Store } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { NOW, exampleYaml, seedConfig, seedJob, seedReview } from "./__fixtures__/seed.ts";
import { createApp, type ApiLogger } from "./app.ts";

const authed = {
  event: {
    requestContext: { authorizer: { jwt: { claims: { sub: "user-1", token_use: "access" } } } },
  },
};

function recordingLog(): ApiLogger & { lines: { level: string; message: string }[] } {
  const lines: { level: string; message: string }[] = [];
  const push = (level: string) => (message: string) => {
    lines.push({ level, message });
  };
  return { lines, info: push("info"), warn: push("warn"), error: push("error") };
}

async function harness(seed?: (store: Store) => Promise<void>) {
  const store = createMemoryStore();
  await seedConfig(store);
  await seed?.(store);
  const log = recordingLog();
  const presigned: string[] = [];
  const dispositions: (string | undefined)[] = [];
  const tailorQueue: string[] = [];
  const rendered: string[] = [];
  const app = createApp({
    store,
    sign: {
      getUrl: (key, ttl, disposition) => {
        presigned.push(key);
        dispositions.push(disposition);
        return Promise.resolve(`https://bucket.s3.amazonaws.com/${key}?X-Amz-Expires=${ttl}`);
      },
      putUrl: (key, ttl, contentType) => {
        presigned.push(`PUT ${key}`);
        return Promise.resolve(
          `https://bucket.s3.amazonaws.com/${key}?X-Amz-Expires=${ttl}&ct=${contentType}`,
        );
      },
    },
    config: createConfigLoader(store.objects),
    enqueueTailor: (jobId) => {
      tailorQueue.push(jobId);
      return Promise.resolve();
    },
    renderCoverLetter: (_profile, letter) => {
      rendered.push(letter.paragraphs.map((p) => p.text).join("\n"));
      return Promise.resolve({ pdf: new TextEncoder().encode("%PDF-fake") });
    },
    now: () => NOW,
    log,
  });
  const call = (path: string, init: RequestInit = {}, env: unknown = authed) =>
    app.request(`/api${path}`, init, env as never);
  /** As the gateway would call the function without an authorizer: no claims at all. */
  const anonymous = (path: string, init: RequestInit = {}) => app.request(`/api${path}`, init, {});
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const put = (body: unknown): RequestInit => ({ ...json(body), method: "PUT" });
  return {
    store,
    app,
    call,
    anonymous,
    json,
    put,
    log,
    presigned,
    dispositions,
    tailorQueue,
    rendered,
  };
}

async function errorOf(res: Response): Promise<{ code: string; message: string }> {
  const body = (await res.json()) as { error: { code: string; message: string } };
  return body.error;
}

describe("authentication", () => {
  it("answers 401 without verified JWT claims, whatever the route", async () => {
    const { call, anonymous } = await harness();
    for (const env of [{}, { event: {} }, { event: { requestContext: {} } }]) {
      const res = await call("/settings", {}, env);
      expect(res.status).toBe(401);
      expect((await errorOf(res)).code).toBe("unauthorized");
    }
    expect((await anonymous("/settings")).status).toBe(401);
    const idToken = {
      event: { requestContext: { authorizer: { jwt: { claims: { sub: "u", token_use: "id" } } } } },
    };
    expect((await call("/settings", {}, idToken)).status).toBe(401);
    expect((await anonymous("/jobs?status=tailoring")).status).toBe(401);
    expect((await anonymous("/jobs/greenhouse:acme:1/promote", { method: "POST" })).status).toBe(
      401,
    );
  });

  it("answers 404 as JSON for unknown routes, after authentication", async () => {
    const { call, anonymous } = await harness();
    expect((await anonymous("/nope")).status).toBe(401);
    const res = await call("/nope");
    expect(res.status).toBe(404);
    expect((await errorOf(res)).code).toBe("not_found");
  });
});

describe("GET /jobs", () => {
  it("lists a status newest first with each job's record, and pages", async () => {
    const { call } = await harness(async (store) => {
      await seedJob(store, "below_threshold", {
        externalId: "1",
        updatedAt: "2026-12-11T00:00:00Z",
      });
      await seedJob(store, "below_threshold", {
        externalId: "2",
        updatedAt: "2026-12-12T00:00:00Z",
      });
      await seedJob(store, "filtered_out", { externalId: "3", filterReasons: ["title"] });
    });
    const first = JobsResponse.parse(
      await (await call("/jobs?status=below_threshold&limit=1")).json(),
    );
    expect(first.items.map((i) => i.job.id)).toEqual(["greenhouse:acme:2"]);
    expect(first.items[0]?.application?.status).toBe("below_threshold");
    expect(first.nextCursor).not.toBeNull();

    const second = JobsResponse.parse(
      await (
        await call(
          `/jobs?status=below_threshold&limit=1&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
        )
      ).json(),
    );
    expect(second.items.map((i) => i.job.id)).toEqual(["greenhouse:acme:1"]);
    expect(second.nextCursor).toBeNull();

    const filtered = JobsResponse.parse(await (await call("/jobs?status=filtered_out")).json());
    expect(filtered.items[0]?.application?.filterReasons).toEqual(["title"]);
  });

  it("lists a company's board across ATSes, newest first, optionally narrowed by status", async () => {
    const { call } = await harness(async (store) => {
      await seedJob(store, "filtered_out", {
        externalId: "1",
        firstSeenAt: "2026-12-01T00:00:00Z",
      });
      await seedJob(store, "tailoring", { externalId: "2", firstSeenAt: "2026-12-03T00:00:00Z" });
      await seedJob(store, "tailoring", {
        ats: "lever",
        externalId: "3",
        firstSeenAt: "2026-12-02T00:00:00Z",
      });
      await seedJob(store, "tailoring", { companyToken: "beta", externalId: "4" });
    });
    const all = JobsResponse.parse(await (await call("/jobs?company=Acme")).json());
    expect(all.items.map((i) => i.job.id)).toEqual([
      "greenhouse:acme:2",
      "lever:acme:3",
      "greenhouse:acme:1",
    ]);
    const paged = JobsResponse.parse(await (await call("/jobs?company=acme&limit=2")).json());
    expect(paged.nextCursor).toBe("2");
    const rest = JobsResponse.parse(
      await (await call("/jobs?company=acme&limit=2&cursor=2")).json(),
    );
    expect(rest.items.map((i) => i.job.id)).toEqual(["greenhouse:acme:1"]);
    expect(rest.nextCursor).toBeNull();

    const narrowed = JobsResponse.parse(
      await (await call("/jobs?company=acme&status=tailoring")).json(),
    );
    expect(narrowed.items.map((i) => i.job.id)).toEqual(["greenhouse:acme:2", "lever:acme:3"]);
  });

  it("rejects a query without status or company, and bad cursors", async () => {
    const { call } = await harness();
    expect((await call("/jobs")).status).toBe(400);
    expect((await call("/jobs?status=nope")).status).toBe(400);
    expect((await call("/jobs?company=acme&cursor=abc")).status).toBe(400);
    expect((await call("/jobs?status=tailoring&limit=500")).status).toBe(400);
  });
});

describe("POST /jobs/:jobId/promote", () => {
  it("moves a filtered-out job to tailoring exactly once", async () => {
    const { call, store } = await harness(async (store) => {
      await seedJob(store, "filtered_out", { filterReasons: ["title"] });
    });
    const res = await call("/jobs/greenhouse:acme:1001/promote", { method: "POST" });
    expect(res.status).toBe(200);
    const { application } = ApplicationResponse.parse(await res.json());
    expect(application.status).toBe("tailoring");
    expect(application.history.at(-1)).toMatchObject({ actor: "user", reason: "promoted" });
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("tailoring");

    const again = await call("/jobs/greenhouse:acme:1001/promote", { method: "POST" });
    expect(again.status).toBe(409);
  });

  it("answers 404 for an unknown job and 400 for a malformed id", async () => {
    const { call } = await harness();
    expect((await call("/jobs/greenhouse:acme:404/promote", { method: "POST" })).status).toBe(404);
    expect((await call("/jobs/not-an-id/promote", { method: "POST" })).status).toBe(400);
  });
});

describe("applications", () => {
  it("lists by status and returns the detail with posting and evaluation", async () => {
    const { call } = await harness(async (store) => {
      const { job } = await seedJob(store, "tailoring");
      await store.evaluations.put({
        jobId: job.id,
        title: job.title,
        companyName: job.companyName,
        postingUrl: job.postingUrl,
        filter: { passed: true, reasons: [], results: [] },
        fit: null,
        policy: null,
        step: null,
        error: null,
      });
    });
    const list = ApplicationsResponse.parse(
      await (await call("/applications?status=tailoring")).json(),
    );
    expect(list.items).toHaveLength(1);
    expect(list.items[0]?.job?.title).toBe("Senior Software Engineer");

    const detail = ApplicationDetail.parse(
      await (await call("/applications/greenhouse:acme:1001")).json(),
    );
    expect(detail.posting?.descriptionHtml).toContain("<p>");
    expect(detail.evaluation?.filter.passed).toBe(true);
    expect(detail.job).not.toHaveProperty("descriptionHtml");
    expect((await call("/applications/greenhouse:acme:404")).status).toBe(404);

    const { counts } = ApplicationCountsResponse.parse(
      await (await call("/applications/counts")).json(),
    );
    expect(counts).toMatchObject({ tailoring: 1, submitted: 0 });
    expect(counts).not.toHaveProperty("discovered");
  });

  it("skips with a reason and refuses where the state machine does", async () => {
    const { call, json } = await harness(async (store) => {
      await seedJob(store, "needs_attention");
    });
    const res = await call("/applications/greenhouse:acme:1001/skip", json({ reason: "stale" }));
    expect(res.status).toBe(200);
    expect(ApplicationResponse.parse(await res.json()).application.history[0]?.reason).toBe(
      "stale",
    );
    const again = await call("/applications/greenhouse:acme:1001/skip", json({}));
    expect(again.status).toBe(409);
  });

  it("records manual outcomes but never approved or submitting (invariant 2)", async () => {
    const { call, json, store } = await harness(async (store) => {
      await seedJob(store, "needs_attention");
    });
    for (const to of ["approved", "submitting", "tailoring"]) {
      const res = await call("/applications/greenhouse:acme:1001/status", json({ to }));
      expect(res.status).toBe(400);
    }
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("needs_attention");

    const submitted = await call(
      "/applications/greenhouse:acme:1001/status",
      json({ to: "submitted", reason: "applied on the site" }),
    );
    expect(submitted.status).toBe(200);
    const rejected = await call(
      "/applications/greenhouse:acme:1001/status",
      json({ to: "rejected" }),
    );
    expect(ApplicationResponse.parse(await rejected.json()).application.status).toBe("rejected");

    const notJson = await call("/applications/greenhouse:acme:1001/status", {
      method: "POST",
      body: "to=offer",
    });
    expect(notJson.status).toBe(400);
  });
});

describe("review", () => {
  it("returns the latest revision's fidelity report, and null when it is missing or unreadable", async () => {
    const report = {
      attempt: 2,
      issues: [],
      judge: {
        model: "test",
        lines: [
          {
            document: "answers",
            path: "question_1",
            verdict: "exaggerated",
            reason: "Overstated.",
          },
        ],
      },
      passed: false,
    };
    const { call, store } = await harness(async (store) => {
      await seedReview(store, {});
    });
    const read = async () =>
      ApplicationDetail.parse(await (await call("/applications/greenhouse:acme:1001")).json());
    const key = (await read()).revisions.at(-1)?.files.fidelityJson ?? "";
    expect(key).toMatch(/fidelity\.json$/);
    await store.objects.put(key, "not json");
    expect((await read()).fidelityReport).toBeNull();
    await store.objects.put(key, JSON.stringify(report));
    expect((await read()).fidelityReport).toEqual(report);
  });

  it("lists ready_for_review with the latest revision and returns revisions, questions and open questions in the detail", async () => {
    const { call } = await harness(async (store) => {
      await seedReview(store, { openQuestion: true });
    });
    const list = ApplicationsResponse.parse(
      await (await call("/applications?status=ready_for_review")).json(),
    );
    expect(list.items[0]?.revision?.rev).toBe(1);
    expect(list.items[0]?.revision?.answers.some((a) => a.source === "open")).toBe(true);

    const detail = ApplicationDetail.parse(
      await (await call("/applications/greenhouse:acme:1001")).json(),
    );
    expect(detail.revisions.map((r) => r.rev)).toEqual([1]);
    expect(detail.questions?.questions.map((q) => q.key)).toEqual([
      "cover_letter_text",
      "question_1",
      "question_2",
    ]);
    expect(detail.openQuestions.map((q) => q.label)).toEqual(["Are you willing to relocate?"]);
  });

  it("approves only the latest revision and never with open questions", async () => {
    const { call, json } = await harness(async (store) => {
      await seedReview(store, { revisions: 2 });
    });
    const stale = await call("/applications/greenhouse:acme:1001/approve", json({ revision: 1 }));
    expect(stale.status).toBe(409);
    expect((await errorOf(stale)).message).toContain("newer revision");

    const res = await call("/applications/greenhouse:acme:1001/approve", json({ revision: 2 }));
    expect(res.status).toBe(200);
    const { application } = ApplicationResponse.parse(await res.json());
    expect(application.status).toBe("approved");
    expect(application.approvedRevision).toBe(2);
    expect(application.history.at(-1)).toMatchObject({ actor: "user", to: "approved" });

    const again = await call("/applications/greenhouse:acme:1001/approve", json({ revision: 2 }));
    expect(again.status).toBe(409);
    expect((await call("/applications/greenhouse:acme:1001/approve", json({}))).status).toBe(400);
  });

  it("refuses to approve while an open question waits", async () => {
    const { call, json } = await harness(async (store) => {
      await seedReview(store, { openQuestion: true });
    });
    const res = await call("/applications/greenhouse:acme:1001/approve", json({ revision: 1 }));
    expect(res.status).toBe(409);
    expect((await errorOf(res)).message).toContain("open questions");
  });

  it("regenerates with feedback and queues the job; promote queues it too", async () => {
    const { call, json, tailorQueue, store } = await harness(async (store) => {
      await seedReview(store);
      await seedJob(store, "below_threshold", { externalId: "1002" });
    });
    const res = await call(
      "/applications/greenhouse:acme:1001/regenerate",
      json({ feedback: "Lead with the payments work." }),
    );
    expect(res.status).toBe(200);
    const { application } = ApplicationResponse.parse(await res.json());
    expect(application.status).toBe("tailoring");
    expect(application.feedback).toBe("Lead with the payments work.");
    expect((await call("/jobs/greenhouse:acme:1002/promote", { method: "POST" })).status).toBe(200);
    expect(tailorQueue).toEqual(["greenhouse:acme:1001", "greenhouse:acme:1002"]);
    expect((await store.applications.get("greenhouse:acme:1002"))?.status).toBe("tailoring");
    const blank = await call(
      "/applications/greenhouse:acme:1001/regenerate",
      json({ feedback: " " }),
    );
    expect(blank.status).toBe(400);
  });

  it("stores an edited cover letter as a user revision, re-renders the PDF and serves the revision", async () => {
    const { call, put, rendered, store } = await harness(async (store) => {
      await seedReview(store);
    });
    const res = await call(
      "/applications/greenhouse:acme:1001/cover-letter",
      put({ text: "Dear Acme,\n\nI built ledgers.\n\nSincerely" }),
    );
    expect(res.status).toBe(200);
    const body = RevisionResponse.parse(await res.json());
    expect(body.revision).toMatchObject({ rev: 2, source: "user", basedOn: 1 });
    expect(body.revision.edited).toEqual(["cover_letter", "answers"]);
    expect(body.revision.coverLetter?.paragraphs.map((p) => p.text)).toEqual([
      "Dear Acme,",
      "I built ledgers.",
      "Sincerely",
    ]);
    expect(body.revision.answers.find((a) => a.key === "cover_letter_text")).toMatchObject({
      source: "user",
      value: "Dear Acme,\n\nI built ledgers.\n\nSincerely",
    });
    expect(rendered).toHaveLength(1);
    const pdfKey = body.revision.files.coverLetterPdf;
    expect(pdfKey).toContain("rev-2/cover-letter.pdf");
    expect(await store.objects.getBytes(pdfKey ?? "")).not.toBeNull();
    expect((await store.objects.get(body.revision.files.coverLetterTxt ?? ""))?.body).toContain(
      "I built ledgers.",
    );

    const fetched = RevisionResponse.parse(
      await (await call("/applications/greenhouse:acme:1001/revisions/2")).json(),
    );
    expect(fetched.revision.rev).toBe(2);
    expect((await call("/applications/greenhouse:acme:1001/revisions/9")).status).toBe(404);
    expect((await call("/applications/greenhouse:acme:1001/revisions/x")).status).toBe(400);
    expect(
      (await call("/applications/greenhouse:acme:1001/cover-letter", put({ text: "" }))).status,
    ).toBe(400);
  });

  it("validates edited answers against the form and stores them as a user revision", async () => {
    const { call, put } = await harness(async (store) => {
      await seedReview(store);
    });
    const bad = await call(
      "/applications/greenhouse:acme:1001/answers",
      put({
        answers: [
          { key: "question_2", value: "maybe" },
          { key: "nope", value: "x" },
        ],
      }),
    );
    expect(bad.status).toBe(400);
    const message = (await errorOf(bad)).message;
    expect(message).toContain("question_2");
    expect(message).toContain("nope");

    const res = await call(
      "/applications/greenhouse:acme:1001/answers",
      put({ answers: [{ key: "question_1", value: "Because of the ledger work." }] }),
    );
    expect(res.status).toBe(200);
    const body = RevisionResponse.parse(await res.json());
    expect(body.revision).toMatchObject({ rev: 2, source: "user", edited: ["answers"] });
    expect(body.revision.answers.find((a) => a.key === "question_1")).toMatchObject({
      source: "user",
      value: "Because of the ledger work.",
    });
    expect(body.revision.answers.find((a) => a.key === "question_2")?.source).toBe("bank");
  });

  it("refuses edits outside review", async () => {
    const { call, put } = await harness(async (store) => {
      await seedReview(store, { status: "approved" });
    });
    const res = await call("/applications/greenhouse:acme:1001/cover-letter", put({ text: "Hi" }));
    expect(res.status).toBe(409);
  });
});

describe("GET /profile", () => {
  it("serves the pushed profile", async () => {
    const { call } = await harness();
    const { profile } = ProfileResponse.parse(await (await call("/profile")).json());
    expect(profile.basics.name).toBe("Alex Example");
  });
});

describe("open questions", () => {
  it("lists open questions, appends the answer to answers.yaml and re-answers the waiting job", async () => {
    const { call, json, store } = await harness(async (store) => {
      await seedReview(store, { openQuestion: true });
    });
    const list = QuestionsResponse.parse(await (await call("/questions")).json());
    expect(list.items).toHaveLength(1);
    const id = list.items[0]?.id ?? "";

    const res = await call(`/questions/${id}/answer`, json({ answer: "yes" }));
    expect(res.status).toBe(200);
    const body = AnswerQuestionResponse.parse(await res.json());
    expect(body.question.status).toBe("answered");
    expect(body.answer).toMatchObject({ id: `q-${id}`, kind: "choice", answer: "yes" });
    expect(body.reansweredJobIds).toEqual(["greenhouse:acme:1001"]);

    const bank = parseConfigFile(
      "answers",
      (await store.objects.get(configKey("answers")))?.body ?? "",
    );
    expect(bank.ok && bank.value.answers.some((a) => a.id === `q-${id}`)).toBe(true);

    const detail = ApplicationDetail.parse(
      await (await call("/applications/greenhouse:acme:1001")).json(),
    );
    expect(detail.application.openQuestionIds).toEqual([]);
    expect(detail.revisions.at(-1)).toMatchObject({ rev: 2, source: "user" });
    expect(detail.revisions.at(-1)?.answers.find((a) => a.key === "question_2")).toMatchObject({
      source: "bank",
      value: "yes",
    });
    expect(detail.openQuestions).toEqual([]);
    expect(QuestionsResponse.parse(await (await call("/questions")).json()).items).toEqual([]);
    expect(
      QuestionsResponse.parse(await (await call("/questions?status=answered")).json()).items,
    ).toHaveLength(1);

    expect((await call(`/questions/${id}/answer`, json({ answer: "yes" }))).status).toBe(409);
    expect((await call("/questions/unknown/answer", json({ answer: "yes" }))).status).toBe(404);
    expect((await call(`/questions/${id}/answer`, json({}))).status).toBe(400);
  });
});

describe("GET /artifacts/url", () => {
  it("signs keys under jobs/ for five minutes and refuses everything else", async () => {
    const { call, presigned } = await harness();
    const ok = await call(
      `/artifacts/url?key=${encodeURIComponent("jobs/greenhouse/acme/1001/posting.json")}`,
    );
    expect(ok.status).toBe(200);
    const body = ArtifactUrlResponse.parse(await ok.json());
    expect(body.url).toContain("X-Amz-Expires=300");
    expect(body.expiresAt).toBe("2026-12-15T12:05:00.000Z");

    for (const key of [
      "config/profile.yaml",
      "jobs/../config/profile.yaml",
      "inbox/raw/1",
      "jobs/",
      "",
    ]) {
      const res = await call(`/artifacts/url?key=${encodeURIComponent(key)}`);
      expect(res.status, key).toBe(400);
    }
    expect((await call("/artifacts/url")).status).toBe(400);
    expect(presigned).toEqual(["jobs/greenhouse/acme/1001/posting.json"]);
  });

  it("names a revision's documents after you and the job", async () => {
    const { call, dispositions } = await harness(async (store) => {
      await seedJob(store, "ready_for_review");
    });
    const get = (key: string, disposition?: string) =>
      call(
        `/artifacts/url?key=${encodeURIComponent(key)}${disposition === undefined ? "" : `&disposition=${disposition}`}`,
      );
    await get("jobs/greenhouse/acme/1001/rev-2/resume.pdf", "attachment");
    await get("jobs/greenhouse/acme/1001/rev-2/cover-letter.pdf");
    await get("jobs/greenhouse/acme/9999/rev-1/resume.pdf", "attachment");
    await get("jobs/greenhouse/acme/1001/rev-2/resume.json");
    expect(dispositions).toEqual([
      'attachment; filename="Alex_Example_Senior_Software_Engineer.pdf"',
      'inline; filename="Alex_Example_Senior_Software_Engineer_Cover_Letter.pdf"',
      "attachment",
      undefined,
    ]);
    expect((await get("jobs/greenhouse/acme/1001/rev-2/resume.pdf", "evil")).status).toBe(400);
  });
});

describe("settings", () => {
  it("reports flags, spend against the budget, caps, config versions and the last run", async () => {
    const { call, store } = await harness(async (store) => {
      await store.counters.addLlmSpend("2026-12-15", 1.25, 3);
      await store.runs.put({
        startedAt: "2026-12-15T06:00:00Z",
        finishedAt: "2026-12-15T06:03:00Z",
        companies: [],
        totalJobs: 120,
        failedCompanies: 1,
        newCount: 4,
        updatedCount: 10,
        closedCount: 2,
        enqueuedCount: 4,
        pendingCount: 0,
      });
    });
    const settings = Settings.parse(await (await call("/settings")).json());
    expect(settings.flags).toEqual({
      pipelineEnabled: true,
      submissionsEnabled: false,
      updatedAt: null,
    });
    expect(settings.spend).toEqual({
      day: "2026-12-15",
      costUsd: 1.25,
      calls: 3,
      budgetUsd: 5,
      usedPercent: 25,
    });
    expect(settings.autonomy.dailySubmissionCap).toBe(10);
    expect(settings.submissionsToday).toBe(0);
    expect(settings.runner.lastHeartbeatAt).toBeNull();
    expect(settings.config.preferences?.etag).toBe(
      (await store.objects.head(configKey("preferences")))?.etag,
    );
    expect(settings.discovery).toMatchObject({ totalJobs: 120, newCount: 4, failedCompanies: 1 });
  });

  it("patches flags and logs which switch changed, not who", async () => {
    const { call, store, log } = await harness();
    const res = await call("/settings/flags", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ submissionsEnabled: true }),
    });
    expect(res.status).toBe(200);
    expect(FlagsResponse.parse(await res.json()).flags).toEqual({
      pipelineEnabled: true,
      submissionsEnabled: true,
      updatedAt: NOW.toISOString(),
    });
    expect((await store.flags.get()).submissionsEnabled).toBe(true);
    expect(log.lines.some((l) => l.message === "flags changed")).toBe(true);

    const empty = await call("/settings/flags", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(empty.status).toBe(400);
  });

  it("reads preferences with an ETag and writes only against the current one", async () => {
    const { call, store } = await harness();
    const current = PreferencesResponse.parse(await (await call("/settings/preferences")).json());
    expect(current.preferences.scoring.minScoreToTailor).toBe(70);

    const edited = {
      ...current.preferences,
      scoring: { ...current.preferences.scoring, minScoreToTailor: 75 },
    };
    const put = (etag: string, preferences: unknown = edited) =>
      call("/settings/preferences", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ preferences, etag }),
      });

    const stale = await put('"stale"');
    expect(stale.status).toBe(409);

    const invalid = await put(current.etag, { ...edited, version: 2 });
    expect(invalid.status).toBe(400);

    const saved = await put(current.etag);
    expect(saved.status).toBe(200);
    const after = PreferencesResponse.parse(await saved.json());
    expect(after.etag).not.toBe(current.etag);

    // The bucket now holds YAML that parses back to the same document, so `ja config pull` works.
    const stored = await store.objects.get(configKey("preferences"));
    expect(parseSearchPreferences(stored?.body ?? "")).toEqual(edited);
    expect(stored?.body.startsWith("#")).toBe(true);

    // A second writer with the old ETag loses.
    expect((await put(current.etag)).status).toBe(409);
    // The example file itself still parses the same as before the edit.
    expect(parseSearchPreferences(exampleYaml("preferences")).scoring.minScoreToTailor).toBe(70);
  });
});

// ---- Runner routes (docs/runner.md#api) -------------------------------------------------------

const asRunner = {
  event: { requestContext: { authorizer: { lambda: { runnerId: "runner-abc" } } } },
};

/** A reviewed job the owner approved: what the runner claims. */
async function seedApproved(store: Store) {
  const { application } = await seedReview(store);
  await store.applications.save(
    { ...application, status: "approved", approvedRevision: 1, updatedAt: NOW.toISOString() },
    application.status,
    application.revisions,
  );
}

describe("runner authentication", () => {
  it("separates the two principals: runner routes take only the runner context, the rest only the JWT", async () => {
    const { call } = await harness();
    // The owner's JWT cannot drive the runner.
    expect((await call("/runner/status")).status).toBe(401);
    expect((await call("/runner/claim", { method: "POST" })).status).toBe(401);
    // The runner cannot use the owner's routes.
    expect((await call("/settings", {}, asRunner)).status).toBe(401);
    expect((await call("/applications?status=approved", {}, asRunner)).status).toBe(401);
    // Nothing at all: 401 too.
    expect((await call("/runner/status", {}, {})).status).toBe(401);
    const empty = { event: { requestContext: { authorizer: { lambda: { runnerId: "" } } } } };
    expect((await call("/runner/status", {}, empty)).status).toBe(401);
    // The right principal works.
    expect((await call("/runner/status", {}, asRunner)).status).toBe(200);
  });
});

describe("runner", () => {
  it("reports status, refuses to claim while submissions are off, and records the heartbeat", async () => {
    const { call, json, store } = await harness(seedApproved);
    const status = RunnerStatusResponse.parse(
      await (await call("/runner/status", {}, asRunner)).json(),
    );
    expect(status).toMatchObject({
      submissionsEnabled: false,
      approved: 1,
      submitting: 0,
      submissionsToday: 0,
      dailySubmissionCap: 10,
    });
    const claim = await call("/runner/claim", json({ runnerVersion: "0.1.0" }), asRunner);
    expect(claim.status).toBe(200);
    expect(ClaimResponse.parse(await claim.json())).toEqual({
      outcome: "submissions_disabled",
      packet: null,
    });
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("approved");
    const beat = await call("/runner/heartbeat", json({ runnerVersion: "0.1.0" }), asRunner);
    expect(RunnerStatusResponse.parse(await beat.json()).runner).toEqual({
      lastHeartbeatAt: NOW.toISOString(),
      lastClaimAt: NOW.toISOString(),
      runnerVersion: "0.1.0",
    });
  });

  it("claims, extends the lease, and records the result once; the web then shows the attempt", async () => {
    const { call, json, store, presigned } = await harness(async (store) => {
      await seedApproved(store);
      await store.flags.set({ submissionsEnabled: true }, NOW);
    });
    const claim = ClaimResponse.parse(
      await (await call("/runner/claim", json({}), asRunner)).json(),
    );
    expect(claim.outcome).toBe("claimed");
    const packet = claim.packet;
    if (packet === null) throw new Error("no packet");
    expect(packet.jobId).toBe("greenhouse:acme:1001");
    expect(packet.plan.map((p) => p.fieldKey)).toEqual([
      "cover_letter_text",
      "question_1",
      "question_2",
    ]);
    expect(packet.documents.resume).toContain("rev-1/resume.pdf");
    expect(packet.artifactUploadUrls.beforeSubmit).toContain(
      `attempts/greenhouse/acme/1001/${NOW.toISOString()}/before-submit.png`,
    );
    expect(presigned).toContain(`PUT attempts/greenhouse/acme/1001/${NOW.toISOString()}/trace.zip`);
    const app = await store.applications.get("greenhouse:acme:1001");
    expect(app?.status).toBe("submitting");
    expect(app?.lease?.owner).toBe("runner-abc");

    const beat = HeartbeatResponse.parse(
      await (
        await call("/runner/greenhouse:acme:1001/heartbeat", { method: "POST" }, asRunner)
      ).json(),
    );
    expect(beat).toEqual({
      lease: "held",
      leaseExpiresAt: packet.leaseExpiresAt,
      submissionsEnabled: true,
    });
    const other = {
      event: { requestContext: { authorizer: { lambda: { runnerId: "runner-xyz" } } } },
    };
    expect(
      HeartbeatResponse.parse(
        await (
          await call("/runner/greenhouse:acme:1001/heartbeat", { method: "POST" }, other)
        ).json(),
      ).lease,
    ).toBe("lost");

    const bad = await call(
      "/runner/greenhouse:acme:1001/result",
      json({ outcome: "needs_attention", reason: "lease_expired" }),
      asRunner,
    );
    expect(bad.status).toBe(400);

    const res = await call(
      "/runner/greenhouse:acme:1001/result",
      json({
        outcome: "submitted",
        evidence: "https://boards.greenhouse.io/acme/jobs/1001/confirmation",
        artifacts: { beforeSubmit: true, afterSubmit: true },
      }),
      asRunner,
    );
    expect(res.status).toBe(200);
    const result = RunnerResultResponse.parse(await res.json());
    expect(result.application.status).toBe("submitted");
    expect(result.application.lease).toBeNull();
    expect(result.attempt.artifacts.afterSubmit).toBe(
      `attempts/greenhouse/acme/1001/${NOW.toISOString()}/after-submit.png`,
    );

    const again = await call(
      "/runner/greenhouse:acme:1001/result",
      json({ outcome: "submitted", evidence: "again" }),
      asRunner,
    );
    expect(again.status).toBe(409);

    const detail = ApplicationDetail.parse(
      await (await call("/applications/greenhouse:acme:1001")).json(),
    );
    expect(detail.attempts.map((a) => a.outcome)).toEqual(["submitted"]);
    const url = await call(
      `/artifacts/url?key=${encodeURIComponent(result.attempt.artifacts.afterSubmit ?? "")}`,
    );
    expect(url.status).toBe(200);
  });

  it("answers 404 and 409 for results on unknown or unleased applications", async () => {
    const { call, json } = await harness(seedApproved);
    const missing = await call(
      "/runner/greenhouse:acme:9/result",
      json({ outcome: "closed", evidence: "404" }),
      asRunner,
    );
    expect(missing.status).toBe(404);
    const unleased = await call(
      "/runner/greenhouse:acme:1001/result",
      json({ outcome: "closed", evidence: "404" }),
      asRunner,
    );
    expect(unleased.status).toBe(409);
    expect((await errorOf(unleased)).message).toContain("lease");
  });
});

describe("POST /applications/:jobId/applied-by-hand", () => {
  it("approves and records the manual submission in one step, under the approve rules", async () => {
    const { call, json, store, log } = await harness(async (store) => {
      await seedReview(store);
    });
    const res = await call(
      "/applications/greenhouse:acme:1001/applied-by-hand",
      json({ revision: 1 }),
    );
    expect(res.status).toBe(200);
    const { application } = ApplicationResponse.parse(await res.json());
    expect(application.status).toBe("submitted");
    expect(application.approvedRevision).toBe(1);
    expect(application.history.slice(-2).map((h) => h.to)).toEqual(["approved", "submitted"]);
    expect(await store.counters.companySubmissionsSince("greenhouse", "acme", "2026-12-01")).toBe(
      1,
    );
    expect(log.lines.some((l) => l.message === "applied by hand")).toBe(true);

    const again = await call(
      "/applications/greenhouse:acme:1001/applied-by-hand",
      json({ revision: 1 }),
    );
    expect(again.status).toBe(409);
  });

  it("refuses with open questions or a stale revision", async () => {
    const { call, json } = await harness(async (store) => {
      await seedReview(store, { openQuestion: true });
    });
    const res = await call(
      "/applications/greenhouse:acme:1001/applied-by-hand",
      json({ revision: 1 }),
    );
    expect(res.status).toBe(409);
    expect((await errorOf(res)).message).toContain("open questions");
    const stale = await call(
      "/applications/greenhouse:acme:1001/applied-by-hand",
      json({ revision: 2 }),
    );
    expect(stale.status).toBe(409);
  });
});

describe("inbox", () => {
  const email = {
    id: "ses-1",
    receivedAt: "2026-12-15T11:00:00.000Z",
    sentAt: null,
    fromAddress: "no-reply@us.greenhouse-mail.io",
    fromName: "Acme",
    subject: "Your application to Acme",
    excerpt: "We will not be moving forward with your application.",
    kind: "rejection" as const,
    classifiedBy: "rules" as const,
    rule: "rejection:not-move-forward",
    ats: "greenhouse" as const,
    companyHint: "Acme",
    titleHint: null,
    jobId: null,
    matchedBy: "none" as const,
    candidates: [],
    action: { type: "none" as const, why: "no application matched" },
    llm: null,
    dismissedAt: null,
    linkedAt: null,
  };

  it("lists unmatched emails, links one without changing the status, and shows it on the application", async () => {
    const { call, json, store } = await harness(async (store) => {
      await seedApproved(store);
      const app = await store.applications.get("greenhouse:acme:1001");
      if (app === null) throw new Error("no app");
      await store.applications.save({ ...app, status: "submitted" }, "approved");
      await store.inbox.put(email);
    });
    const list = InboxResponse.parse(await (await call("/inbox")).json());
    expect(list.items.map((e) => e.id)).toEqual(["ses-1"]);

    const linked = await call("/inbox/ses-1/link", json({ jobId: "greenhouse:acme:1001" }));
    expect(linked.status).toBe(200);
    expect(InboxEventResponse.parse(await linked.json()).event).toMatchObject({
      jobId: "greenhouse:acme:1001",
      matchedBy: "user",
      action: { type: "suggested", to: "rejected" },
    });
    expect((await store.applications.get("greenhouse:acme:1001"))?.status).toBe("submitted");
    expect((await call("/inbox/ses-1/link", json({ jobId: "greenhouse:acme:1001" }))).status).toBe(
      409,
    );
    expect((await call("/inbox/nope/dismiss", json({}))).status).toBe(404);

    const detail = ApplicationDetail.parse(
      await (await call("/applications/greenhouse:acme:1001")).json(),
    );
    expect(detail.emails.map((e) => e.id)).toEqual(["ses-1"]);
    expect(InboxResponse.parse(await (await call("/inbox")).json()).items).toEqual([]);
  });

  it("dismisses an unmatched email into the dismissed list", async () => {
    const { call, json } = await harness(async (store) => {
      await store.inbox.put(email);
    });
    expect((await call("/inbox/ses-1/dismiss", json({}))).status).toBe(200);
    const dismissed = InboxResponse.parse(await (await call("/inbox?state=dismissed")).json());
    expect(dismissed.items.map((e) => e.id)).toEqual(["ses-1"]);
    expect((await call("/inbox?state=matched")).status).toBe(400);
  });

  it("the inbox is the owner's: the runner token cannot read it", async () => {
    const { call } = await harness();
    expect((await call("/inbox", {}, asRunner)).status).toBe(401);
  });
});

describe("GET /runner/:jobId/verification-code", () => {
  it("gives the lease holder the code that arrived during the attempt, and never logs it", async () => {
    const { call, json, store, log } = await harness(async (store) => {
      await seedApproved(store);
      await store.flags.set({ submissionsEnabled: true }, NOW);
    });
    await call("/runner/claim", json({}), asRunner);
    const path = "/runner/greenhouse:acme:1001/verification-code";
    expect(VerificationCodeResponse.parse(await (await call(path, {}, asRunner)).json())).toEqual({
      lease: "held",
      code: null,
      receivedAt: null,
    });
    await store.codes.put({
      messageId: "ses-code",
      receivedAt: NOW.toISOString(),
      code: "q7Rk2PzX",
      ats: "greenhouse",
      companyHint: "Acme",
      jobId: null,
    });
    expect(VerificationCodeResponse.parse(await (await call(path, {}, asRunner)).json())).toEqual({
      lease: "held",
      code: "q7Rk2PzX",
      receivedAt: NOW.toISOString(),
    });
    expect(JSON.stringify(log.lines)).not.toContain("q7Rk2PzX");
    // The owner's JWT cannot fetch codes; another runner gets nothing.
    expect((await call(path)).status).toBe(401);
    const other = {
      event: { requestContext: { authorizer: { lambda: { runnerId: "runner-x" } } } },
    };
    expect(
      VerificationCodeResponse.parse(await (await call(path, {}, other)).json()).code,
    ).toBeNull();
  });
});
