import { Job, SearchPreferences } from "@job-agent/core";

/** A fictional, fully-populated posting; override what the test is about. */
export function makeJob(overrides: Partial<Job> = {}): Job {
  return Job.parse({
    id: "greenhouse:acme:1001",
    ats: "greenhouse",
    companyToken: "acme",
    companyName: "Acme",
    externalId: "1001",
    title: "Senior Software Engineer",
    locations: ["Remote - US"],
    workplaceType: "remote",
    employmentType: "full_time",
    department: "Engineering",
    postingUrl: "https://boards.greenhouse.io/acme/jobs/1001",
    applyUrl: "https://boards.greenhouse.io/acme/jobs/1001#app",
    descriptionText: "Build payment systems in TypeScript. We offer visa sponsorship.",
    descriptionHtml: "<p>Build payment systems in TypeScript.</p>",
    compensation: { min: 160000, max: 200000, currency: "USD", interval: "year", raw: null },
    postedAt: "2026-12-01T00:00:00Z",
    contentHash: "abc",
    firstSeenAt: "2026-12-01T00:00:00Z",
    lastSeenAt: "2026-12-15T00:00:00Z",
    ...overrides,
  });
}

/** The committed example preferences (profile/preferences.example.yaml), as a parsed object. */
export function makePreferences(overrides: Record<string, unknown> = {}): SearchPreferences {
  return SearchPreferences.parse({
    version: 1,
    roles: {
      titles: ["software engineer", "backend engineer", "platform engineer"],
      excludeTitleKeywords: ["intern", "principal", "director", "manager"],
      seniority: ["mid", "senior"],
    },
    locations: {
      remote: "preferred",
      remoteRegions: ["US"],
      cities: ["Denver, CO", "New York, NY"],
    },
    compensation: { minBaseSalary: 150000, currency: "USD" },
    workAuthorization: { authorizedCountries: ["US"], requiresSponsorship: false },
    scoring: { minScoreToTailor: 70, guidance: ["Prefer product companies to consulting firms."] },
    autonomy: { perCompanyCapPer30Days: 2 },
    ...overrides,
  });
}

export const NOW = new Date("2026-12-15T12:00:00Z");
