import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import {
  parseAnswerBank,
  parseCompanyList,
  parseConfigFile,
  parseProfile,
  parseSearchPreferences,
} from "./config.ts";

const repoFile = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

function issueMessages(parse: () => unknown): string[] {
  try {
    parse();
  } catch (error) {
    if (error instanceof ZodError) return error.issues.map((issue) => issue.message);
    throw error;
  }
  return [];
}

describe("committed config templates stay valid", () => {
  it("parses profile/profile.example.yaml", () => {
    const profile = parseProfile(repoFile("profile/profile.example.yaml"));
    expect(profile.experience.length).toBeGreaterThan(0);
  });

  it("parses profile/preferences.example.yaml and applies defaults", () => {
    const prefs = parseSearchPreferences(repoFile("profile/preferences.example.yaml"));
    expect(prefs.locations.cities).toEqual(["Denver, CO", "New York, NY"]);
    expect(prefs.autonomy.mode).toBe("review_all");
  });

  it("parses profile/answers.example.yaml", () => {
    expect(parseAnswerBank(repoFile("profile/answers.example.yaml")).eeo.gender).toBe("decline");
  });

  it("parses config/companies.yaml", () => {
    expect(parseCompanyList(repoFile("config/companies.yaml")).version).toBe(1);
  });
});

describe("schema guards", () => {
  it("rejects duplicate ids in a profile", () => {
    const yaml = `
version: 1
basics: { name: A, email: a@example.com, location: X }
experience:
  - id: job
    company: C
    title: T
    start: "2020-01"
    end: null
    bullets:
      - { id: same, text: one }
      - { id: same, text: two }
`;
    expect(issueMessages(() => parseProfile(yaml))).toContain('duplicate id "same"');
  });

  it("rejects the same board listed twice", () => {
    const yaml = `
version: 1
companies:
  - { name: A, ats: greenhouse, token: acme }
  - { name: A again, ats: greenhouse, token: ACME }
`;
    expect(issueMessages(() => parseCompanyList(yaml))).toContain(
      "duplicate company greenhouse:acme",
    );
  });
});

describe("parseConfigFile", () => {
  it("returns the parsed value with defaults applied", () => {
    const result = parseConfigFile("companies", "version: 1\ncompanies: []\n");
    expect(result).toEqual({ ok: true, value: { version: 1, companies: [] } });
  });

  it("reports schema problems as 'path: message' lines", () => {
    const result = parseConfigFile(
      "companies",
      "version: 1\ncompanies:\n  - { name: A, ats: workday, token: 'bad token' }\n",
    );
    expect(result).toEqual({
      ok: false,
      issues: [
        'companies[0].ats: Invalid option: expected one of "greenhouse"|"lever"|"ashby"',
        "companies[0].token: must be the board's URL path segment",
      ],
    });
  });

  it("reports YAML syntax errors with a position", () => {
    const result = parseConfigFile("answers", "version: 1\nanswers: [\n");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatch(/^line \d+, col \d+: /);
  });
});
