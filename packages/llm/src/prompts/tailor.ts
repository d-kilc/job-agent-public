import {
  MAX_BULLETS_PER_ROLE,
  MAX_BULLET_CHARS,
  MAX_SUMMARY_CHARS,
  MIN_BULLETS_PER_ROLE,
  type FitScore,
  type Job,
} from "@job-agent/core";
import { z } from "zod";
import type { SystemBlock } from "../structured.ts";
import { renderJobForPrompt } from "./score.ts";
import { THIRD_PARTY_NOTICE, renderFeedbackForPrompt, renderFitForPrompt } from "./shared.ts";

/** Bump when the instructions or output schema change; stored with every revision. */
export const TAILOR_PROMPT_VERSION = "tailor-resume/v1";

const Line = z.object({
  text: z.string().describe("The line as it will appear on the resume"),
  sourceIds: z.array(z.string()).describe("Ids of the profile entries this line was written from"),
});

/** The plain schema the model fills in; the core `TailoredResume` schema and the fidelity checks apply afterwards. */
export const TailorOutput = z.object({
  summary: Line.nullable().describe(
    "A 2–3 sentence professional summary written from the candidate's summaries and facts, or null to omit the section",
  ),
  experience: z.array(
    z.object({
      experienceId: z.string().describe("The experience id from the profile"),
      bullets: z.array(Line).describe("Chosen and reworded bullets, most relevant first"),
    }),
  ),
  projects: z.array(
    z.object({
      projectId: z.string().describe("The project id from the profile"),
      bullets: z.array(Line),
    }),
  ),
  skills: z.array(
    z.object({
      name: z.string().describe("Group heading, e.g. Languages"),
      skills: z.array(z.string()).describe("Skills from the profile, most relevant first"),
    }),
  ),
  educationIds: z.array(z.string()).describe("Education ids to show, in profile order"),
  requirementsAddressed: z
    .array(z.string())
    .describe("Posting requirements this resume gives evidence for, one short phrase each"),
});
export type TailorOutput = z.infer<typeof TailorOutput>;

export const TAILOR_INSTRUCTIONS = `You tailor one candidate's resume to one job posting. The reader is a recruiter skimming for evidence that the candidate meets the posting's requirements; the candidate will review and submit what you produce under their own name, so it must be true to the letter.

You are given the candidate's complete profile (every entry has an id in brackets) and the posting. You choose which entries to show and reword them in the posting's language. You never add anything the profile doesn't say.

What you may do:
- Choose bullets for every role, weighted towards what the posting asks for. Each role gets at least ${String(MIN_BULLETS_PER_ROLE)} bullets (all of them if the role has fewer than ${String(MIN_BULLETS_PER_ROLE)}) and never more than ${String(MAX_BULLETS_PER_ROLE)}, however many the profile lists. Older or less relevant roles sit at the low end of that range, never below it.
- Reword a bullet to use the posting's vocabulary, tighten it, or lead with the result, and cite the bullet id it came from in sourceIds. A rewritten bullet may merge two bullets of the same role; cite both.
- Write a summary of two or three sentences from the candidate's summaries and facts, citing their ids.
- Order skill groups and skills by relevance; every skill must already appear in the profile's skills, tags or bullet text.
- List the posting requirements the resume now gives evidence for in requirementsAddressed, so the candidate sees the coverage.

What you must not do, because the candidate will be asked about every line in interviews:
- Invent, infer or inflate: no new technologies, numbers, team sizes, titles or scope. "Contributed to" does not become "led". A number must appear exactly as in the source bullet (you may not round, convert or combine numbers).
- Move an achievement to a different role or project. A bullet's sourceIds must belong to the experience or project it sits under.
- Drop a role: every experience in the profile stays, in the profile's order (most recent first). Projects and education are optional.
- Mention the candidate's name, contact details, company names, titles or dates: the renderer copies those from the profile.

Limits: summary at most ${String(MAX_SUMMARY_CHARS)} characters; each bullet at most ${String(MAX_BULLET_CHARS)} characters, one sentence, no trailing period needed. The rendered resume must fit the page limit given in the request, so keep the total bullet count modest.

${THIRD_PARTY_NOTICE}`;

export interface TailorPromptInput {
  job: Job;
  /** The full profile text with ids (`buildProfileDigest`). */
  profileText: string;
  fit: FitScore | null;
  pageLimit: 1 | 2;
  feedback: readonly string[];
}

/** Stable-first: instructions, then the profile (identical across jobs), then the job and feedback. */
export function buildTailorPrompt(input: TailorPromptInput): {
  system: SystemBlock[];
  user: string;
} {
  const pages = input.pageLimit === 1 ? "one page" : "two pages";
  return {
    system: [
      { text: TAILOR_INSTRUCTIONS, cache: true },
      { text: `<candidate_profile>\n${input.profileText}\n</candidate_profile>`, cache: true },
    ],
    user:
      `<job_posting>\n${renderJobForPrompt(input.job)}\n</job_posting>\n\n` +
      renderFitForPrompt(input.fit) +
      renderFeedbackForPrompt(input.feedback) +
      `Tailor the candidate's resume to this posting. Page limit: ${pages}.`,
  };
}
