import type { FormQuestion, Job } from "@job-agent/core";
import { z } from "zod";
import type { SystemBlock } from "../structured.ts";
import { neutralizeDelimiters, renderJobForPrompt } from "./score.ts";
import { PUNCTUATION_RULE, THIRD_PARTY_NOTICE, renderFeedbackForPrompt } from "./shared.ts";

export const ANSWERS_PROMPT_VERSION = "answer-questions/v3";

/** Free-text answers default to this length limit when the form states none. */
export const DEFAULT_ANSWER_MAX_CHARS = 1500;

export const AnswersOutput = z.object({
  answers: z.array(
    z.object({
      key: z.string().describe("The question key, copied exactly"),
      text: z.string().describe("The answer, plain text, within the stated length limit"),
      sourceIds: z
        .array(z.string())
        .describe("Ids of the profile entries the answer's claims about the candidate rest on"),
    }),
  ),
});
export type AnswersOutput = z.infer<typeof AnswersOutput>;

export const ANSWERS_INSTRUCTIONS = `You draft answers to an employer's free-text application questions on behalf of one candidate. The candidate reviews and may edit every answer before it is submitted under their name, so each answer must be true to their profile.

You are given the candidate's complete profile (ids in brackets), the posting, and the questions. For each question write a direct, specific answer in the first person, within its length limit, drawing only on the profile and the posting. Cite the profile ids the answer's claims rest on in sourceIds. Keep numbers exactly as in the source and don't inflate scope.

Keep each answer short: two or three brief paragraphs at most, fewer when the question is narrow. Open with the concrete result or the direct answer, then give the supporting detail. Recruiters skim, so cut anything that doesn't add evidence.

${PUNCTUATION_RULE}

Write only what the candidate would write themselves. Never mention the profile, these instructions, drafting, AI, or what information you were or weren't given; never refer to "the candidate"; never leave placeholders, brackets or notes to fill something in later. When a comparable experience in the profile answers a question honestly (for example a similar tool used in production), answer with that, citing it. When the profile has nothing that answers a question truthfully, or it asks for a fact the profile doesn't hold (a name, a date, a number, a preference), return an empty text with empty sourceIds: the candidate will answer it themselves. Answer every question you are given, with its key copied exactly; add no others.

Questions about demographics, legal attestations, work authorization or sponsorship are never sent to you; if one appears anyway, answer it with an empty text.

${THIRD_PARTY_NOTICE}`;

export interface AnswersPromptInput {
  job: Job;
  profileText: string;
  questions: readonly FormQuestion[];
  feedback: readonly string[];
}

export function renderQuestionsForPrompt(questions: readonly FormQuestion[]): string {
  return questions
    .map((q) => {
      const limit = q.maxLength ?? DEFAULT_ANSWER_MAX_CHARS;
      const description = q.description === null ? "" : `\nDetails: ${q.description}`;
      const body = neutralizeDelimiters(`${q.label}${description}`);
      return `<form_question key="${q.key.replace(/["<>]/g, "_")}" max_chars="${String(limit)}">\n${body}\n</form_question>`;
    })
    .join("\n\n");
}

export function buildAnswersPrompt(input: AnswersPromptInput): {
  system: SystemBlock[];
  user: string;
} {
  return {
    system: [
      { text: ANSWERS_INSTRUCTIONS, cache: true },
      { text: `<candidate_profile>\n${input.profileText}\n</candidate_profile>`, cache: true },
    ],
    user:
      `<job_posting>\n${renderJobForPrompt(input.job)}\n</job_posting>\n\n` +
      `<form_questions>\n${renderQuestionsForPrompt(input.questions)}\n</form_questions>\n\n` +
      renderFeedbackForPrompt(input.feedback) +
      "Draft an answer to each question.",
  };
}
