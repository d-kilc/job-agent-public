import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { detectAts, fetchGreenhouseQuestions } from "@job-agent/ats";
import {
  parseConfigFile,
  type AnswerBank,
  type FillPlan,
  type FormQuestions,
  type Profile,
} from "@job-agent/core";
import { buildFillPlan, resolveAnswers } from "@job-agent/pipeline";
import type { ApplyAdapter, FormSnapshot, LocalFiles } from "./adapters/types.ts";
import type { Session } from "./browser.ts";
import { compareForm } from "./compare.ts";
import type { RunLogger } from "./run.ts";

/**
 * `ja-runner dry-run <url>` (docs/runner.md#commands): the plan a real run would get, built here
 * from the local profile and answer bank with the same resolver the tailor stage uses (no LLM, so
 * free-text questions stay blank), then open, inspect, compare and fill. `submit` is never called,
 * and the caller has already installed the network block.
 */

export interface LocalProfile {
  profile: Profile;
  bank: AnswerBank;
}

/** profile/profile.yaml and profile/answers.yaml from the repo (the owner's real files, never logged). */
export async function readLocalProfile(repoRoot: string): Promise<LocalProfile> {
  const read = async <K extends "profile" | "answers">(kind: K) => {
    const path = join(repoRoot, "profile", `${kind}.yaml`);
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      throw new Error(`${path} is missing: copy profile/${kind}.example.yaml and fill it in`);
    }
    const parsed = parseConfigFile(kind, text);
    if (!parsed.ok) throw new Error(`${path}:\n  ${parsed.issues.join("\n  ")}`);
    return parsed.value;
  };
  return { profile: await read("profile"), bank: await read("answers") };
}

/** The reviewed questions a real packet would carry, fetched from the board's public API. */
export async function fetchQuestions(
  url: string,
  fetchImpl: typeof fetch,
  now: Date,
): Promise<FormQuestions> {
  const detected = detectAts(url);
  if (detected.ats !== "greenhouse" || detected.token === null || detected.jobId === null) {
    throw new Error(
      "dry-run supports Greenhouse job URLs (boards.greenhouse.io/<token>/jobs/<id>)",
    );
  }
  const { questions } = await fetchGreenhouseQuestions(
    {
      name: detected.token,
      ats: "greenhouse",
      token: detected.token,
      region: detected.region,
      priority: "normal",
      enabled: true,
    },
    detected.jobId,
    { fetch: fetchImpl },
  );
  return {
    jobId: `greenhouse:${detected.token.toLowerCase()}:${detected.jobId}`,
    source: "api",
    fetchedAt: now.toISOString(),
    hash: "",
    questions,
  };
}

export function planFromProfile(questions: FormQuestions, local: LocalProfile): FillPlan {
  const resolved = resolveAnswers({
    questions: questions.questions,
    profile: local.profile,
    bank: local.bank,
    coverLetterText: null,
  });
  return buildFillPlan({ answers: resolved.answers }, questions.questions);
}

export interface DryRunReport {
  snapshot: FormSnapshot | null;
  closed: boolean;
  compare: ReturnType<typeof compareForm> | null;
  filled: string[];
  failed: { key: string; reason: string }[];
  /** Where the full-page screenshot was written. */
  screenshot: string;
}

export async function dryRun(
  session: Session,
  adapter: ApplyAdapter,
  input: {
    url: string;
    plan: FillPlan;
    questions: FormQuestions | null;
    files: LocalFiles;
    screenshotPath: string;
  },
  log: RunLogger,
): Promise<DryRunReport> {
  const opened = await adapter.open(session.page, input.url);
  if (opened === "closed") {
    await session.screenshot(input.screenshotPath);
    return {
      snapshot: null,
      closed: true,
      compare: null,
      filled: [],
      failed: [],
      screenshot: input.screenshotPath,
    };
  }
  const snapshot = await adapter.inspect(session.page);
  const compare = compareForm(snapshot, input.questions, input.plan);
  log.info("form inspected", { fields: snapshot.fields.length, ok: compare.ok });
  const report = await adapter.fill(session.page, input.plan, input.files, input.questions);
  await session.screenshot(input.screenshotPath);
  return {
    snapshot,
    closed: false,
    compare,
    filled: report.filled,
    failed: report.failed,
    screenshot: input.screenshotPath,
  };
}

/** A sanitised copy of the page for `fixtures/`: scripts, trackers and the challenge widgets removed. */
export async function sanitizedHtml(session: Session): Promise<string> {
  return session.page.evaluate(() => {
    const doc = document.documentElement.cloneNode(true) as HTMLElement;
    for (const el of doc.querySelectorAll(
      "script, iframe, noscript, link[rel=preload], meta[name=csrf-token]",
    )) {
      el.remove();
    }
    return `<!DOCTYPE html>\n${doc.outerHTML}`;
  });
}
