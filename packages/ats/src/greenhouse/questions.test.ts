import { readFileSync } from "node:fs";
import type { Company } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import {
  GreenhouseJobWithQuestions,
  fetchGreenhouseQuestions,
  greenhouseQuestionsUrl,
  normalizeGreenhouseQuestions,
} from "./questions.ts";

const payload: unknown = JSON.parse(
  readFileSync(new URL("./__fixtures__/job-questions.json", import.meta.url), "utf8"),
);
const company: Company = {
  name: "Acme",
  ats: "greenhouse",
  token: "acme",
  region: "us",
  priority: "normal",
  enabled: true,
};

describe("normalizeGreenhouseQuestions", () => {
  const questions = normalizeGreenhouseQuestions(GreenhouseJobWithQuestions.parse(payload));
  const byKey = new Map(questions.map((q) => [q.key, q]));

  it("keeps form order, picks the upload field for resume and cover letter, drops hidden fields", () => {
    expect(questions.map((q) => q.key)).toEqual([
      "first_name",
      "last_name",
      "email",
      "phone",
      "resume",
      "cover_letter",
      "question_1",
      "question_2",
      "question_3",
      "question_4",
      "question_5",
      "location",
      "gender",
      "veteran_status",
      "demographic_question_500",
    ]);
    expect(byKey.get("resume")).toMatchObject({ kind: "file", category: "resume", required: true });
    expect(byKey.get("cover_letter")).toMatchObject({ kind: "file", category: "cover_letter" });
  });

  it("maps field types to kinds and option values to strings", () => {
    expect(byKey.get("question_2")).toMatchObject({
      kind: "select",
      category: "authorization",
      options: [
        { label: "Yes", value: "1" },
        { label: "No", value: "0" },
      ],
    });
    expect(byKey.get("question_3")?.category).toBe("authorization");
    expect(byKey.get("question_4")).toMatchObject({
      kind: "textarea",
      category: "custom",
      description: "<p>A few sentences are plenty.</p>",
      required: true,
    });
    expect(byKey.get("question_5")).toMatchObject({ kind: "multiselect", category: "custom" });
    expect(byKey.get("location")).toMatchObject({ kind: "location", category: "standard" });
  });

  it("files every compliance and demographic question under eeo regardless of its label", () => {
    expect(byKey.get("gender")?.category).toBe("eeo");
    expect(byKey.get("veteran_status")?.category).toBe("eeo");
    expect(byKey.get("demographic_question_500")).toMatchObject({
      category: "eeo",
      kind: "select",
      options: [
        { label: "Asian", value: "9001" },
        { label: "I don't wish to answer", value: "9002" },
      ],
    });
  });

  it("skips a question of an unknown shape instead of guessing", () => {
    const odd = GreenhouseJobWithQuestions.parse({
      id: 1,
      questions: [
        { label: "No fields" },
        { label: "Fine", fields: [{ name: "q", type: "textarea" }] },
      ],
    });
    expect(normalizeGreenhouseQuestions(odd).map((q) => q.key)).toEqual(["q"]);
  });
});

describe("fetchGreenhouseQuestions", () => {
  it("builds the questions URL per region", () => {
    expect(greenhouseQuestionsUrl(company, "1001")).toBe(
      "https://boards-api.greenhouse.io/v1/boards/acme/jobs/1001?questions=true",
    );
    expect(greenhouseQuestionsUrl({ ...company, region: "eu" }, "7")).toBe(
      "https://boards-api.eu.greenhouse.io/v1/boards/acme/jobs/7?questions=true",
    );
  });

  it("fetches, validates and normalises, returning the raw payload too", async () => {
    const calls: string[] = [];
    const fetchImpl = ((url: string) => {
      calls.push(url);
      return Promise.resolve(new Response(JSON.stringify(payload), { status: 200 }));
    }) as unknown as typeof fetch;
    const result = await fetchGreenhouseQuestions(company, "1001", { fetch: fetchImpl });
    expect(calls).toEqual([greenhouseQuestionsUrl(company, "1001")]);
    expect(result.questions).toHaveLength(15);
    expect(result.raw).toEqual(payload);
  });
});
