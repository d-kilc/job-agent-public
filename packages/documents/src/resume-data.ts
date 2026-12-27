import {
  coverLetterText,
  resumeFileName,
  type CoverLetter,
  type Profile,
  type TailoredResume,
} from "@job-agent/core";
import { z } from "zod";

/**
 * What the Typst templates read (docs/documents.md#rendering-with-typst). Names, titles,
 * companies, dates and contact details are copied from the profile by id here, never generated.
 */
export const RenderContact = z.object({
  name: z.string().min(1),
  email: z.string().min(1),
  phone: z.string().nullable(),
  location: z.string(),
  links: z.array(z.object({ label: z.string(), url: z.string(), display: z.string() })),
});
export type RenderContact = z.infer<typeof RenderContact>;

export const ResumeRenderInput = z.object({
  /** PDF title metadata: the file name without `.pdf`. */
  title: z.string().min(1),
  contact: RenderContact,
  summary: z.string().nullable(),
  experience: z.array(
    z.object({
      title: z.string(),
      company: z.string(),
      location: z.string().nullable(),
      period: z.string(),
      bullets: z.array(z.string().min(1)),
    }),
  ),
  projects: z.array(
    z.object({
      name: z.string(),
      url: z.string().nullable(),
      display: z.string().nullable(),
      bullets: z.array(z.string().min(1)),
    }),
  ),
  education: z.array(
    z.object({
      degree: z.string(),
      institution: z.string(),
      period: z.string().nullable(),
      details: z.array(z.string()),
    }),
  ),
  skills: z.array(z.object({ name: z.string(), skills: z.array(z.string()) })),
});
export type ResumeRenderInput = z.infer<typeof ResumeRenderInput>;

export const CoverLetterRenderInput = z.object({
  title: z.string().min(1),
  contact: RenderContact,
  date: z.string(),
  recipient: z.object({ company: z.string(), role: z.string() }),
  paragraphs: z.array(z.string().min(1)).min(1),
});
export type CoverLetterRenderInput = z.infer<typeof CoverLetterRenderInput>;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2022-03` → `Mar 2022`. Anything else is passed through. */
export function formatYearMonth(value: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (match === null) return value;
  const month = MONTHS[Number(match[2]) - 1];
  return month === undefined ? value : `${month} ${match[1]}`;
}

/** `Mar 2022 – Present`, `Mar 2022 – Jan 2024`, or just the end for education without a start. */
export function formatPeriod(
  start: string | undefined,
  end: string | null | undefined,
): string | null {
  const from = start === undefined ? null : formatYearMonth(start);
  const to = end === undefined ? null : end === null ? "Present" : formatYearMonth(end);
  if (from === null && to === null) return null;
  if (from === null) return to;
  if (to === null) return from;
  return `${from} – ${to}`;
}

/** A URL as people print it: no scheme, no `www.`, no trailing slash. */
export function displayUrl(url: string): string {
  return url
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/+$/, "");
}

export function buildContact(profile: Profile): RenderContact {
  const { basics } = profile;
  return {
    name: basics.name,
    email: basics.email,
    phone: basics.phone ?? null,
    location: basics.location,
    links: basics.links.map((l) => ({ label: l.label, url: l.url, display: displayUrl(l.url) })),
  };
}

/** The PDF title: the resume file name without its extension. */
export function documentTitle(profile: Profile, kind: "resume" | "cover_letter"): string {
  const base = resumeFileName(profile).replace(/\.pdf$/, "");
  return kind === "resume" ? base : base.replace(/-Resume$/, "-Cover-Letter");
}

export function coverLetterFileName(profile: Profile): string {
  return `${documentTitle(profile, "cover_letter")}.pdf`;
}

export class UnknownIdError extends Error {
  constructor(kind: string, id: string) {
    super(`${kind} "${id}" is not in the profile`);
    this.name = "UnknownIdError";
  }
}

/**
 * The resume render input: every id in the tailored resume is resolved against the profile and
 * the fixed facts (titles, companies, dates, education) are copied from there. Throws on an
 * unknown id; the fidelity checks should have caught that first.
 */
export function buildResumeData(profile: Profile, resume: TailoredResume): ResumeRenderInput {
  const experience = resume.experience.map((entry) => {
    const role = profile.experience.find((e) => e.id === entry.experienceId);
    if (role === undefined) throw new UnknownIdError("experience", entry.experienceId);
    return {
      title: role.title,
      company: role.company,
      location: role.location ?? null,
      period: formatPeriod(role.start, role.end) ?? "",
      bullets: entry.bullets.map((b) => b.text),
    };
  });
  const projects = resume.projects.map((entry) => {
    const project = profile.projects.find((p) => p.id === entry.projectId);
    if (project === undefined) throw new UnknownIdError("project", entry.projectId);
    return {
      name: project.name,
      url: project.url ?? null,
      display: project.url === undefined ? null : displayUrl(project.url),
      bullets: entry.bullets.map((b) => b.text),
    };
  });
  const education = resume.educationIds.map((id) => {
    const edu = profile.education.find((e) => e.id === id);
    if (edu === undefined) throw new UnknownIdError("education", id);
    return {
      degree: edu.field === undefined ? edu.degree : `${edu.degree} in ${edu.field}`,
      institution: edu.institution,
      period: formatPeriod(edu.start, edu.end),
      details: edu.details,
    };
  });
  return ResumeRenderInput.parse({
    title: documentTitle(profile, "resume"),
    contact: buildContact(profile),
    summary: resume.summary?.text ?? null,
    experience,
    projects,
    education,
    skills: resume.skills.filter((g) => g.skills.length > 0),
  });
}

/** `December 15, 2026`. */
export function formatLetterDate(date: Date): string {
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function buildCoverLetterData(
  profile: Profile,
  letter: CoverLetter,
  job: { companyName: string; title: string },
  date: Date,
): CoverLetterRenderInput {
  return CoverLetterRenderInput.parse({
    title: documentTitle(profile, "cover_letter"),
    contact: buildContact(profile),
    date: formatLetterDate(date),
    recipient: { company: job.companyName, role: job.title },
    paragraphs: coverLetterText(letter)
      .split("\n\n")
      .filter((p) => p.trim() !== ""),
  });
}
