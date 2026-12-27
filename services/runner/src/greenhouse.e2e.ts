import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { FillPlan, FormQuestions } from "@job-agent/core";
import type { BrowserContext } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { greenhouseAdapter } from "./adapters/greenhouse.ts";
import { blockSubmissions, launch, openSession } from "./browser.ts";

/**
 * The Greenhouse adapter against the sanitised fixture form, in headless Chromium
 * (docs/runner.md#testing). Run with `pnpm --filter @job-agent/runner test:e2e`.
 */

const FIXTURES = join(import.meta.dirname, "../fixtures/greenhouse");

let server: Server;
let base: string;
let posts = 0;
const codes: string[] = [];
let dir: string;
let context: BrowserContext;

beforeAll(async () => {
  const pages: Record<string, Buffer> = {
    "/acme/jobs/1": await readFile(join(FIXTURES, "application.html")),
    "/acme/jobs/1/confirmation": await readFile(join(FIXTURES, "confirmation.html")),
    "/acme/jobs/2": await readFile(join(FIXTURES, "security-code.html")),
    "/acme/jobs/2/confirmation": await readFile(join(FIXTURES, "confirmation.html")),
  };
  server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    if (req.method === "POST" && path === "/acme/jobs/2/code") {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString()));
      req.on("end", () => {
        codes.push(body);
        res.writeHead(body === "q7Rk2PzX" ? 200 : 400).end();
      });
      return;
    }
    if (req.method === "POST" && path === "/acme/jobs/1") {
      posts += 1;
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
      return;
    }
    const body = pages[path];
    if (body === undefined) {
      res.writeHead(404, { "content-type": "text/html" }).end("<h1>Not found</h1>");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  dir = await mkdtemp(join(tmpdir(), "runner-e2e-"));
  await writeFile(join(dir, "resume.pdf"), "%PDF-1.4 fixture resume");
  context = await launch({ profileDir: join(dir, "profile"), headless: true, browser: "chromium" });
});

afterAll(async () => {
  await context.close();
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  await rm(dir, { recursive: true, force: true });
});

const questions: FormQuestions = {
  jobId: "greenhouse:acme:1",
  source: "api",
  fetchedAt: "2026-12-15T12:00:00Z",
  hash: "h",
  questions: [
    {
      key: "question_2",
      label: "Are you willing to relocate?",
      description: null,
      required: true,
      kind: "select",
      options: [
        { label: "Yes", value: "1" },
        { label: "No", value: "0" },
      ],
      category: "custom",
      maxLength: null,
    },
  ],
};

const text = (fieldKey: string, value: string, required = true): FillPlan[number] => ({
  fieldKey,
  label: fieldKey,
  kind: "text",
  required,
  value,
  document: null,
});

/** Fictional values only (invariant 5). */
const plan: FillPlan = [
  text("first_name", "Jordan"),
  text("last_name", "Example"),
  text("email", "jordan@example.com"),
  text("phone", "+1 303 555 0100"),
  {
    fieldKey: "location",
    label: "Location",
    kind: "location",
    required: true,
    value: "Denver, CO",
    document: null,
  },
  {
    fieldKey: "resume",
    label: "Resume",
    kind: "file",
    required: true,
    value: "resume",
    document: "resume",
  },
  { ...text("question_1", "Because of the payments work."), kind: "textarea" },
  {
    fieldKey: "question_2",
    label: "Relocate?",
    kind: "select",
    required: true,
    value: "0",
    document: null,
  },
  text("question_3", "https://example.com/in/jordan", false),
];

describe("greenhouse adapter (fixture form)", () => {
  it("opens, inspects and fills every planned value, then confirms the submission by URL", async () => {
    const session = await openSession(context);
    const page = session.page;
    expect(await greenhouseAdapter.open(page, `${base}/acme/jobs/1`)).toBe("form");

    const snapshot = await greenhouseAdapter.inspect(page);
    const byKey = new Map(snapshot.fields.map((f) => [f.key, f]));
    expect([...byKey.keys()]).toEqual([
      "first_name",
      "last_name",
      "email",
      "country",
      "phone",
      "location",
      "resume",
      "cover_letter",
      "question_1",
      "question_2",
      "question_3",
      "gender",
    ]);
    expect(byKey.get("question_2")).toMatchObject({
      kind: "select",
      required: true,
      options: ["Yes", "No"],
      label: "Are you willing to relocate?",
    });
    expect(byKey.get("country")?.derived).toBe(true);
    expect(byKey.get("location")?.kind).toBe("location");
    expect(byKey.get("resume")).toMatchObject({ kind: "file", required: true });
    expect(byKey.get("gender")).toMatchObject({ kind: "select", required: false });
    expect(byKey.get("question_3")?.required).toBe(false);

    const report = await greenhouseAdapter.fill(
      page,
      plan,
      { resume: join(dir, "resume.pdf"), coverLetter: null },
      questions,
    );
    expect(report.failed).toEqual([]);
    expect(report.filled).toEqual(plan.map((p) => p.fieldKey));

    // Read back from the page itself.
    expect(await page.inputValue("#first_name")).toBe("Jordan");
    expect(await page.inputValue("#phone")).toBe("+1 303 555 0100");
    expect(await page.inputValue("#candidate-location")).toBe("Denver, Colorado, United States");
    expect(await page.inputValue("#question_1")).toBe("Because of the payments work.");
    expect(
      await page.locator("#question_2").evaluate((el) => (el as HTMLElement).dataset.selected),
    ).toBe("No");
    expect(
      await page.locator("#country").evaluate((el) => (el as HTMLElement).dataset.selected),
    ).toBe("United States");
    expect(
      await page.locator("#resume").evaluate((el) => (el as HTMLInputElement).files?.length),
    ).toBe(1);

    expect(await greenhouseAdapter.observe(page)).toEqual({
      kind: "unknown",
      url: `${base}/acme/jobs/1`,
    });
    const outcome = await greenhouseAdapter.submit(page);
    expect(outcome).toEqual({ kind: "confirmed", evidence: `${base}/acme/jobs/1/confirmation` });
    expect(posts).toBe(1);
    await session.close();
  });

  it("reports the fields the form rejects when the plan leaves a required one empty", async () => {
    const session = await openSession(context);
    await greenhouseAdapter.open(session.page, `${base}/acme/jobs/1`);
    await greenhouseAdapter.fill(
      session.page,
      plan.filter((p) => p.fieldKey !== "email"),
      { resume: join(dir, "resume.pdf"), coverLetter: null },
      questions,
    );
    expect(await greenhouseAdapter.submit(session.page)).toEqual({
      kind: "validation_errors",
      fields: ["email"],
    });
    expect(posts).toBe(1);
    await session.close();
  });

  it("types an emailed security code, case kept, and confirms (M8)", async () => {
    const session = await openSession(context);
    await session.page.goto(`${base}/acme/jobs/2`);
    expect(await greenhouseAdapter.observe(session.page)).toEqual({ kind: "verification_code" });
    expect(await greenhouseAdapter.enterCode(session.page, "q7Rk2PzX")).toEqual({
      kind: "confirmed",
      evidence: `${base}/acme/jobs/2/confirmation`,
    });
    expect(codes).toEqual(["q7Rk2PzX"]);
    await session.close();
  });

  it("finds a missing posting closed", async () => {
    const session = await openSession(context);
    expect(await greenhouseAdapter.open(session.page, `${base}/acme/jobs/404`)).toBe("closed");
    await session.close();
  });

  it("dry-run block: a submit attempt never reaches the server", async () => {
    const blocked: string[] = [];
    const dry = await launch({
      profileDir: join(dir, "profile-dry"),
      headless: true,
      browser: "chromium",
    });
    try {
      await blockSubmissions(dry, ["127.0.0.1"], (url) => blocked.push(url));
      const session = await openSession(dry);
      await greenhouseAdapter.open(session.page, `${base}/acme/jobs/1`);
      await greenhouseAdapter.fill(
        session.page,
        plan,
        { resume: join(dir, "resume.pdf"), coverLetter: null },
        questions,
      );
      const outcome = await greenhouseAdapter.submit(session.page);
      expect(outcome.kind).not.toBe("confirmed");
      expect(blocked).toEqual([`${base}/acme/jobs/1`]);
      expect(posts).toBe(1);
      await session.close();
    } finally {
      await dry.close();
    }
  });
});
