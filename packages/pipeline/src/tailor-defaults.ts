import { fetchGreenhouseQuestions, type HttpDeps } from "@job-agent/ats";
import { Company, type Job } from "@job-agent/core";
import {
  buildCoverLetterData,
  buildResumeData,
  renderDocument,
  type RenderOptions,
} from "@job-agent/documents";
import {
  draftAnswers,
  judgeFidelity,
  tailorResume,
  writeCoverLetter,
  type StructuredCaller,
} from "@job-agent/llm";
import type { ConfigLoader } from "@job-agent/store";
import type { DocumentRenderer, QuestionsFetcher, TailorSteps } from "./stages/tailor.ts";

/**
 * The production adapters for `runTailor` (the stage itself only sees the interfaces). Shared by
 * the tailor Lambda and `ja tailor`, so a local run exercises exactly what the cloud runs.
 */

/** The four LLM steps bound to one caller (docs/llm.md#steps). */
export function createTailorSteps(call: StructuredCaller, now: () => Date): TailorSteps {
  const deps = { call, now };
  return {
    tailor: (input) => tailorResume(deps, input),
    judge: (input) => judgeFidelity(deps, input),
    coverLetter: (input) => writeCoverLetter(deps, input),
    answers: (input) => draftAnswers(deps, input),
  };
}

/**
 * Form questions per ATS (docs/pipeline.md#4-tailor, step 2): Greenhouse from its public API;
 * Lever and Ashby return null until their fetchers exist (M7+), so the tailor stage produces a
 * resume (and a cover letter when the posting asks) without answers.
 */
export function createQuestionsFetcher(config: ConfigLoader, http: HttpDeps): QuestionsFetcher {
  return async (job: Job) => {
    if (job.ats !== "greenhouse") return null;
    const { value } = await config.load("companies");
    const known = value.companies.find(
      (c) => c.ats === "greenhouse" && c.token.toLowerCase() === job.companyToken.toLowerCase(),
    );
    const company =
      known ?? Company.parse({ name: job.companyName, ats: "greenhouse", token: job.companyToken });
    const { questions, raw } = await fetchGreenhouseQuestions(company, job.externalId, http);
    return { source: "api", questions, raw };
  };
}

/** The renderer: Typst through `@job-agent/documents` (docs/documents.md#rendering-with-typst). */
export function createRenderer(now: () => Date, options: RenderOptions = {}): DocumentRenderer {
  return {
    resume: (profile, resume) =>
      renderDocument("resume", buildResumeData(profile, resume), options),
    coverLetter: (profile, letter, job) =>
      renderDocument("cover_letter", buildCoverLetterData(profile, letter, job, now()), options),
  };
}
