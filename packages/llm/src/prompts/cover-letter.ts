import type { FitScore, Job } from "@job-agent/core";
import { z } from "zod";
import type { SystemBlock } from "../structured.ts";
import { renderJobForPrompt } from "./score.ts";
import {
  PUNCTUATION_RULE,
  THIRD_PARTY_NOTICE,
  renderFeedbackForPrompt,
  renderFitForPrompt,
} from "./shared.ts";

export const COVER_LETTER_PROMPT_VERSION = "cover-letter/v2";

/** The prompt's target; the deterministic check allows 150–320 words (docs/llm.md#cover-letter). */
export const COVER_LETTER_TARGET_WORDS = { min: 180, max: 280 } as const;

export const CoverLetterOutput = z.object({
  paragraphs: z.array(
    z.object({
      text: z.string().describe("One paragraph of plain text"),
      sourceIds: z
        .array(z.string())
        .describe(
          "Ids of the profile entries the paragraph's claims about the candidate rest on; empty for a paragraph only about the company or role",
        ),
    }),
  ),
});
export type CoverLetterOutput = z.infer<typeof CoverLetterOutput>;

export const COVER_LETTER_INSTRUCTIONS = `You write a short cover letter from one candidate to one employer. The reader is the hiring manager; the candidate will send it under their own name after reviewing it, so every claim about them must come from their profile.

You are given the candidate's complete profile (ids in brackets) and the posting. Write ${String(COVER_LETTER_TARGET_WORDS.min)}–${String(COVER_LETTER_TARGET_WORDS.max)} words in three or four paragraphs:
1. Why this role and this company, specific to what the posting actually says (its product, problems or stack), not generic praise.
2. Two or three achievements from the profile that speak to the posting's requirements, each with the bullet ids it came from in that paragraph's sourceIds. Keep numbers exactly as in the source; don't inflate scope or ownership.
3. A plain close: what the candidate would bring, and that they'd welcome a conversation.

Write in the first person, in a direct, warm, specific voice. No salutation or signature lines (the renderer adds them), no "I am writing to express my interest", no flattery, no restating the resume, no clichés about passion. Sentences about the company must be supported by the posting; sentences about the candidate by the profile. Don't mention the candidate's name or contact details.

${PUNCTUATION_RULE}

${THIRD_PARTY_NOTICE}`;

export interface CoverLetterPromptInput {
  job: Job;
  profileText: string;
  fit: FitScore | null;
  feedback: readonly string[];
}

export function buildCoverLetterPrompt(input: CoverLetterPromptInput): {
  system: SystemBlock[];
  user: string;
} {
  return {
    system: [
      { text: COVER_LETTER_INSTRUCTIONS, cache: true },
      { text: `<candidate_profile>\n${input.profileText}\n</candidate_profile>`, cache: true },
    ],
    user:
      `<job_posting>\n${renderJobForPrompt(input.job)}\n</job_posting>\n\n` +
      renderFitForPrompt(input.fit) +
      renderFeedbackForPrompt(input.feedback) +
      "Write the cover letter for this posting.",
  };
}
