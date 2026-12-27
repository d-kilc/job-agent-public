import { z } from "zod";
import { Slug, YearMonth } from "./primitives.ts";

/**
 * One achievement, written once by the user. Tailoring may select and reword bullets but every
 * tailored line must cite the id of the bullet it came from (docs/documents.md).
 */
export const Bullet = z.object({
  id: Slug,
  text: z.string().min(1),
  /** Skills and themes used to pick relevant bullets, e.g. ["typescript", "aws", "leadership"]. */
  tags: z.array(z.string()).default([]),
});
export type Bullet = z.infer<typeof Bullet>;

export const Experience = z.object({
  id: Slug,
  company: z.string(),
  title: z.string(),
  location: z.string().optional(),
  start: YearMonth,
  /** null means current role. */
  end: YearMonth.nullable(),
  bullets: z.array(Bullet).min(1),
});
export type Experience = z.infer<typeof Experience>;

export const Project = z.object({
  id: Slug,
  name: z.string(),
  url: z.url().optional(),
  /** false keeps the project out of resumes and cover letters; answers may still cite it. */
  inDocuments: z.boolean().default(true),
  bullets: z.array(Bullet).min(1),
});
export type Project = z.infer<typeof Project>;

export const Education = z.object({
  id: Slug,
  institution: z.string(),
  degree: z.string(),
  field: z.string().optional(),
  start: YearMonth.optional(),
  end: YearMonth.optional(),
  details: z.array(z.string()).default([]),
});
export type Education = z.infer<typeof Education>;

/** Additional true statements usable in cover letters and answers, but not resume bullets. */
export const Fact = z.object({ id: Slug, text: z.string().min(1) });
export type Fact = z.infer<typeof Fact>;

/** The master profile: the single source of truth for every generated document. profile/profile.yaml */
export const Profile = z
  .object({
    version: z.literal(1),
    basics: z.object({
      name: z.string().min(1),
      email: z.email(),
      phone: z.string().optional(),
      location: z.string(),
      headline: z.string().optional(),
      links: z.array(z.object({ label: z.string(), url: z.url() })).default([]),
    }),
    /** Alternative professional summaries; tailoring picks the best fit. */
    summaries: z.array(Fact).default([]),
    experience: z.array(Experience).min(1),
    projects: z.array(Project).default([]),
    education: z.array(Education).default([]),
    skills: z.array(z.object({ name: z.string(), skills: z.array(z.string()).min(1) })).default([]),
    facts: z.array(Fact).default([]),
  })
  .superRefine((profile, ctx) => {
    const ids = [
      ...profile.summaries.map((s) => s.id),
      ...profile.facts.map((f) => f.id),
      ...profile.experience.flatMap((e) => [e.id, ...e.bullets.map((b) => b.id)]),
      ...profile.projects.flatMap((p) => [p.id, ...p.bullets.map((b) => b.id)]),
      ...profile.education.map((e) => e.id),
    ];
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) ctx.addIssue({ code: "custom", message: `duplicate id "${id}"` });
      seen.add(id);
    }
  });
export type Profile = z.infer<typeof Profile>;

export const Seniority = z.enum([
  "intern",
  "junior",
  "mid",
  "senior",
  "staff",
  "principal",
  "manager",
  "director",
]);
export type Seniority = z.infer<typeof Seniority>;

/** What to look for and how autonomous to be. profile/preferences.yaml */
export const SearchPreferences = z.object({
  version: z.literal(1),
  roles: z.object({
    /** Title phrases that make a posting relevant, e.g. "software engineer", "platform engineer". */
    titles: z.array(z.string()).min(1),
    /** Title words that rule a posting out, e.g. "intern", "principal". */
    excludeTitleKeywords: z.array(z.string()).default([]),
    seniority: z.array(Seniority).default([]),
  }),
  locations: z.object({
    remote: z.enum(["only", "preferred", "accepted", "no"]),
    /** Regions a remote role must allow, e.g. ["US"]. Empty means any. */
    remoteRegions: z.array(z.string()).default([]),
    /** On-site or hybrid locations the user accepts, e.g. ["New York, NY"]. */
    cities: z.array(z.string()).default([]),
  }),
  compensation: z
    .object({
      minBaseSalary: z.number().int().positive().optional(),
      currency: z.string().length(3).default("USD"),
    })
    .prefault({}),
  workAuthorization: z.object({
    /** Countries the user may work in without sponsorship, e.g. ["US"]. */
    authorizedCountries: z.array(z.string()).min(1),
    requiresSponsorship: z.boolean(),
  }),
  scoring: z
    .object({
      /** Jobs scoring below this stop at below_threshold instead of being tailored. */
      minScoreToTailor: z.number().int().min(0).max(100).default(70),
      /**
       * Soft preferences in the user's words that the scoring step weighs, e.g. "prefer product
       * companies to consulting firms". Not a filter: a job that contradicts one is scored lower, not dropped.
       */
      guidance: z.array(z.string().min(1)).default([]),
    })
    .prefault({}),
  spend: z
    .object({
      /** Hard cap on LLM spend per calendar day (UTC), checked before every call. */
      dailyLlmBudgetUsd: z.number().positive().default(5),
    })
    .prefault({}),
  autonomy: z
    .object({
      /** review_all: every application waits for approval. auto_submit: the policy may approve. */
      mode: z.enum(["review_all", "auto_submit"]).default("review_all"),
      autoSubmitMinScore: z.number().int().min(0).max(100).default(85),
      dailySubmissionCap: z.number().int().positive().default(10),
      perCompanyCapPer30Days: z.number().int().positive().default(2),
    })
    .prefault({}),
});
export type SearchPreferences = z.infer<typeof SearchPreferences>;

/** A reusable answer to an application question. profile/answers.yaml */
export const Answer = z.object({
  id: Slug,
  /** Case-insensitive phrases that identify the question, e.g. ["sponsorship", "visa"]. */
  match: z.array(z.string()).min(1),
  /** The answer text, or the exact option label for choice questions. */
  answer: z.string(),
  kind: z.enum(["text", "choice", "boolean", "number"]).default("text"),
});
export type Answer = z.infer<typeof Answer>;

export const AnswerBank = z.object({
  version: z.literal(1),
  answers: z.array(Answer),
  /** Voluntary self-identification answers. The default is to decline for every question. */
  eeo: z
    .object({
      gender: z.string().default("decline"),
      race: z.string().default("decline"),
      veteran: z.string().default("decline"),
      disability: z.string().default("decline"),
    })
    .prefault({}),
});
export type AnswerBank = z.infer<typeof AnswerBank>;

// ---- Lookups shared by tailoring, the fidelity checks and the review screen -------------------

export type ProfileSection = "summary" | "experience" | "project" | "education" | "fact";

export interface ProfileSource {
  id: string;
  section: ProfileSection;
  /** The experience or project a bullet belongs to; the entry's own id for the rest. */
  parentId: string;
  text: string;
}

/** Every citable entry of the profile by id: summaries, experiences and their bullets, projects and theirs, education, facts. */
export function profileSources(profile: Profile): Map<string, ProfileSource> {
  const sources = new Map<string, ProfileSource>();
  for (const s of profile.summaries) {
    sources.set(s.id, { id: s.id, section: "summary", parentId: s.id, text: s.text });
  }
  for (const role of profile.experience) {
    sources.set(role.id, {
      id: role.id,
      section: "experience",
      parentId: role.id,
      text: `${role.title}, ${role.company}`,
    });
    for (const b of role.bullets) {
      sources.set(b.id, { id: b.id, section: "experience", parentId: role.id, text: b.text });
    }
  }
  for (const project of profile.projects) {
    sources.set(project.id, {
      id: project.id,
      section: "project",
      parentId: project.id,
      text: project.name,
    });
    for (const b of project.bullets) {
      sources.set(b.id, { id: b.id, section: "project", parentId: project.id, text: b.text });
    }
  }
  for (const e of profile.education) {
    sources.set(e.id, {
      id: e.id,
      section: "education",
      parentId: e.id,
      text: `${e.degree}, ${e.institution}`,
    });
  }
  for (const f of profile.facts) {
    sources.set(f.id, { id: f.id, section: "fact", parentId: f.id, text: f.text });
  }
  return sources;
}

/** Years from the earliest experience start to `now`, to the nearest tenth. */
export function yearsOfExperience(profile: Profile, now: Date): number {
  const starts = profile.experience.map((e) => Date.parse(`${e.start}-01T00:00:00Z`));
  const earliest = Math.min(...starts);
  if (!Number.isFinite(earliest)) return 0;
  const years = (now.getTime() - earliest) / (365.25 * 24 * 60 * 60 * 1000);
  return Math.max(0, Math.round(years * 10) / 10);
}

/** Over ten years of experience earns a second page (docs/documents.md#resume-layout). */
export const TWO_PAGE_EXPERIENCE_YEARS = 10;

export function resumePageLimit(profile: Profile, now: Date): 1 | 2 {
  return yearsOfExperience(profile, now) > TWO_PAGE_EXPERIENCE_YEARS ? 2 : 1;
}

/** The profile resumes and cover letters are built from: projects marked `inDocuments: false` are left out. */
export function documentProfile(profile: Profile): Profile {
  return { ...profile, projects: profile.projects.filter((p) => p.inDocuments) };
}

export type DownloadedDocument = "resume" | "cover_letter";

/** Plain ASCII words joined by underscores: safe in a file name and in a Content-Disposition header. */
function underscored(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f'\u2019]/g, "")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== "")
    .join("_");
}

/**
 * What a downloaded document is called: `First_Last_Job_Title.pdf` for the resume, with
 * `_Cover_Letter` added for the letter (docs/documents.md#resume-layout).
 */
export function downloadFileName(
  profile: Profile,
  jobTitle: string,
  document: DownloadedDocument,
): string {
  const title = underscored(jobTitle).slice(0, 100).replace(/_+$/, "");
  const parts = [underscored(profile.basics.name), title];
  if (document === "cover_letter") parts.push("Cover_Letter");
  const stem = parts.filter((part) => part !== "").join("_");
  return `${stem === "" ? "Resume" : stem}.pdf`;
}

/** `First-Last-Resume.pdf`: the PDF title (docs/documents.md#resume-layout). */
export function resumeFileName(profile: Profile): string {
  const stem = profile.basics.name
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/^./, (c) => c.toUpperCase()))
    .join("-");
  return `${stem === "" ? "Resume" : stem}-Resume.pdf`;
}
