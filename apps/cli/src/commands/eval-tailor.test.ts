import { createMemoryStore } from "@job-agent/store";
import { describe, expect, it } from "vitest";
import { makeJob } from "../__fixtures__/job.ts";
import { localConfig, pickTailorPostings, seedTailorEval } from "./eval-tailor.ts";

const apply = makeJob({ id: "greenhouse:acme:1", externalId: "1" });
const maybe = makeJob({ id: "greenhouse:acme:2", externalId: "2" });
const no = makeJob({ id: "greenhouse:acme:3", externalId: "3" });
const labelled = (jobId: string, label: "apply" | "maybe" | "no" | null) => ({
  jobId: jobId as never,
  title: "t",
  company: "c",
  url: "https://example.com",
  label,
});
const scoring = {
  postings: [no, maybe, apply],
  labels: {
    version: 1 as const,
    items: [
      labelled(no.id, "no"),
      labelled(maybe.id, "maybe"),
      labelled(apply.id, "apply"),
      labelled("greenhouse:acme:9", "apply"),
    ],
  },
};

describe("pickTailorPostings", () => {
  it("prefers the dedicated set, capped at the limit", () => {
    const picked = pickTailorPostings([apply, maybe], scoring, 1);
    expect(picked.jobs.map((j) => j.id)).toEqual([apply.id]);
    expect(picked.source).toContain("evals/tailoring/postings.json");
  });

  it("falls back to scoring postings labelled apply, then maybe, skipping missing ones", () => {
    const picked = pickTailorPostings([], scoring, 10);
    expect(picked.jobs.map((j) => j.id)).toEqual([apply.id, maybe.id]);
    expect(pickTailorPostings([], scoring, 1).jobs.map((j) => j.id)).toEqual([apply.id]);
  });
});

describe("seedTailorEval", () => {
  it("stores each posting as a job and an application in `tailoring`, through the state machine", async () => {
    const store = createMemoryStore();
    await seedTailorEval(store, [apply, maybe], "2026-12-16T10:00:00.000Z");
    const app = await store.applications.get(apply.id);
    expect(app?.status).toBe("tailoring");
    expect(app?.history.map((h) => h.to)).toEqual(["scored", "tailoring"]);
    expect(await store.jobs.get(maybe.id)).not.toBeNull();
    expect(await store.objects.get(`jobs/greenhouse/acme/2/posting.json`)).not.toBeNull();
  });
});

describe("localConfig", () => {
  it("serves the given files with a constant etag", async () => {
    const loader = localConfig({
      profile: { x: 1 } as never,
      preferences: {} as never,
      answers: {} as never,
      companies: { version: 1, companies: [] } as never,
    });
    await expect(loader.load("companies")).resolves.toEqual({
      value: { version: 1, companies: [] },
      etag: "local",
    });
  });
});
