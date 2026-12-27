import { describe, expect, it } from "vitest";
import { fakeCaller, now, reply } from "../__fixtures__/caller.ts";
import { exampleJob, exampleProfile } from "../__fixtures__/example.ts";
import { LlmOutputError } from "../errors.ts";
import { TAILOR_PROMPT_VERSION } from "../prompts/tailor.ts";
import { tailorResume, validateTailorOutput } from "./tailor.ts";

const profile = exampleProfile();

const good = {
  summary: { text: "Platform engineer.", sourceIds: ["summary-platform"] },
  experience: [
    {
      experienceId: "acme-payments",
      bullets: [
        { text: "Rewrote the ledger.", sourceIds: ["acme-ledger-rewrite"] },
        { text: "Added idempotency keys.", sourceIds: ["acme-idempotency"] },
      ],
    },
    {
      experienceId: "initech",
      bullets: [
        { text: "Built CI.", sourceIds: ["initech-ci"] },
        { text: "Migrated to AWS.", sourceIds: ["initech-aws-migration"] },
      ],
    },
  ],
  projects: [
    {
      projectId: "proj-budget-cli",
      bullets: [{ text: "Users.", sourceIds: ["proj-budget-cli-users"] }],
    },
  ],
  skills: [{ name: "Languages", skills: ["TypeScript"] }],
  educationIds: ["edu-state"],
  requirementsAddressed: ["TypeScript", "Postgres"],
};

describe("validateTailorOutput", () => {
  it("accepts a resume whose ids all exist in the right sections", () => {
    expect(validateTailorOutput(good, profile)).toEqual({ ok: true, value: good });
  });

  it("rejects unknown ids and bullets moved between roles", () => {
    const bad = {
      ...good,
      experience: [
        { ...good.experience[0], bullets: [{ text: "x", sourceIds: ["initech-ci"] }] },
        { experienceId: "nowhere", bullets: [{ text: "y", sourceIds: ["made-up"] }] },
      ],
      educationIds: ["edu-nope"],
    };
    const result = validateTailorOutput(bad, profile);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toEqual([
      'experience[0].bullets[0]: "initech-ci" is not a bullet of acme-payments',
      'experience[1].experienceId: "nowhere" is not an experience id',
      'experience[1].bullets[0]: unknown id "made-up"',
      'educationIds: unknown id "edu-nope"',
    ]);
  });

  it("rejects a summary without sources and null output", () => {
    expect(validateTailorOutput(null, profile).ok).toBe(false);
    expect(
      validateTailorOutput({ ...good, summary: { text: "x", sourceIds: [] } }, profile).ok,
    ).toBe(false);
  });
});

describe("tailorResume", () => {
  it("sends the full profile, job, fit and feedback, and returns the validated resume", async () => {
    const { call, requests } = fakeCaller([reply(good)]);
    const result = await tailorResume(
      { call, now },
      {
        profile,
        job: exampleJob(),
        fit: null,
        pageLimit: 1,
        feedback: ["experience[0].bullets[1]: number 40% not in source"],
      },
    );
    expect(result.output).toEqual(good);
    expect(result.promptVersion).toBe(TAILOR_PROMPT_VERSION);
    expect(result.attempts).toBe(1);
    const request = requests[0];
    if (request === undefined) throw new Error("no request");
    expect(request.effort).toBe("high");
    expect(request.system[1]?.text).toContain("[acme-mentoring]");
    expect(request.system[1]?.cache).toBe(true);
    expect(request.messages[0]?.content).toContain("<feedback>");
    expect(request.messages[0]?.content).toContain("Page limit: one page");
  });

  it("retries once with the issues, then fails", async () => {
    const bad = { ...good, educationIds: ["edu-nope"] };
    const { call, requests } = fakeCaller([reply(bad), reply(bad)]);
    await expect(
      tailorResume({ call, now }, { profile, job: exampleJob(), fit: null, pageLimit: 2 }),
    ).rejects.toBeInstanceOf(LlmOutputError);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.messages[2]?.content).toContain('educationIds: unknown id "edu-nope"');
  });
});
