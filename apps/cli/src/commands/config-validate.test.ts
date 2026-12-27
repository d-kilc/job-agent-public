import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { configFiles, renderReport, validateConfig } from "./config-validate.ts";

/** Reads a file from the repository (the committed, fictional example templates). */
const repoFile = (path: string) =>
  readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8");

/** A fake repo: real files are the example templates renamed; anything else is missing. */
function fakeRepo(overrides: Record<string, string | null> = {}) {
  const files: Record<string, string | null> = {
    [configFiles.profile.path]: repoFile("profile/profile.example.yaml"),
    [configFiles.preferences.path]: repoFile("profile/preferences.example.yaml"),
    [configFiles.answers.path]: repoFile("profile/answers.example.yaml"),
    [configFiles.companies.path]:
      "version: 1\ncompanies:\n  - { name: Acme, ats: greenhouse, token: acme }\n",
    ...overrides,
  };
  return { readFile: (path: string) => Promise.resolve(files[path] ?? null) };
}

describe("validateConfig", () => {
  it("passes a complete, valid set and summarises counts only", async () => {
    const report = await validateConfig(fakeRepo());
    expect(report.ok).toBe(true);
    expect(report.files.map((f) => [f.kind, f.status, f.summary])).toEqual([
      ["profile", "ok", "2 roles, 5 bullets, 1 projects"],
      ["preferences", "ok", "3 title phrases, remote: preferred"],
      ["answers", "ok", "4 answers"],
      ["companies", "ok", "1 companies, 1 enabled"],
    ]);
    // Summaries never leak values from the files.
    const rendered = renderReport(report);
    expect(rendered).not.toContain("Alex");
    expect(rendered).not.toContain("example.com");
    expect(rendered).toContain("All 4 config files are valid.");
  });

  it("reports a missing profile file with the template to copy", async () => {
    const report = await validateConfig(fakeRepo({ [configFiles.answers.path]: null }));
    expect(report.ok).toBe(false);
    const answers = report.files.find((f) => f.kind === "answers");
    expect(answers?.status).toBe("missing");
    expect(answers?.issues[0]).toContain("cp profile/answers.example.yaml profile/answers.yaml");
  });

  it("reports schema problems with their path", async () => {
    const broken = repoFile("profile/preferences.example.yaml").replace(
      "remote: preferred",
      "remote: sometimes",
    );
    const report = await validateConfig(fakeRepo({ [configFiles.preferences.path]: broken }));
    const prefs = report.files.find((f) => f.kind === "preferences");
    expect(prefs?.status).toBe("invalid");
    expect(prefs?.issues).toEqual([
      'locations.remote: Invalid option: expected one of "only"|"preferred"|"accepted"|"no"',
    ]);
  });

  it("reports YAML syntax errors with a position", async () => {
    const report = await validateConfig(
      fakeRepo({ [configFiles.companies.path]: "version: 1\ncompanies:\n  - name: [\n" }),
    );
    const companies = report.files.find((f) => f.kind === "companies");
    expect(companies?.status).toBe("invalid");
    expect(companies?.issues[0]).toMatch(/^line \d+, col \d+: /);
  });

  it("renders one block per file and a closing line", async () => {
    const report = await validateConfig(fakeRepo({ [configFiles.profile.path]: "version: 2\n" }));
    const rendered = renderReport(report);
    expect(rendered).toContain("✗ profile/profile.yaml\n    version: Invalid input: expected 1");
    expect(rendered).toContain("✓ config/companies.yaml  (1 companies, 1 enabled)");
    expect(rendered).toContain("1 of 4 config files need attention.");
  });
});
