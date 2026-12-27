import { readFileSync } from "node:fs";
import { parseConfigFile, type Job, type Profile, type SearchPreferences } from "@job-agent/core";

/** Reads a committed, fictional example template from the repository root. */
function repoFile(path: string): string {
  return readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8");
}

export function exampleProfile(): Profile {
  const parsed = parseConfigFile("profile", repoFile("profile/profile.example.yaml"));
  if (!parsed.ok) throw new Error(parsed.issues.join("\n"));
  return parsed.value;
}

export function examplePreferences(): SearchPreferences {
  const parsed = parseConfigFile("preferences", repoFile("profile/preferences.example.yaml"));
  if (!parsed.ok) throw new Error(parsed.issues.join("\n"));
  return parsed.value;
}

export function exampleJob(overrides: Partial<Job> = {}): Job {
  return {
    id: "greenhouse:acme:1001",
    ats: "greenhouse",
    companyToken: "acme",
    companyName: "Acme",
    externalId: "1001",
    title: "Senior Backend Engineer",
    locations: ["Remote - US"],
    workplaceType: "remote",
    employmentType: "full_time",
    department: "Engineering",
    postingUrl: "https://boards.greenhouse.io/acme/jobs/1001",
    applyUrl: "https://boards.greenhouse.io/acme/jobs/1001#app",
    descriptionText: "Own the ledger service. TypeScript, Postgres, AWS.",
    descriptionHtml: "<p>Own the ledger service.</p>",
    compensation: { min: 170000, max: 210000, currency: "USD", interval: "year", raw: null },
    postedAt: "2026-12-01T00:00:00Z",
    contentHash: "abc",
    firstSeenAt: "2026-12-01T00:00:00Z",
    lastSeenAt: "2026-12-15T00:00:00Z",
    ...overrides,
  };
}
