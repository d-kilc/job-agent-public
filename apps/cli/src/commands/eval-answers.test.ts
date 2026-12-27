import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseConfigFile, type AnswerBank, type Profile } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { AnswersEvalSet, renderAnswersEval, runAnswersEval } from "./eval-answers.ts";

const ROOT = join(import.meta.dirname, "../../../..");

function example<K extends "profile" | "answers">(kind: K) {
  const text = readFileSync(join(ROOT, "profile", `${kind}.example.yaml`), "utf8");
  const parsed = parseConfigFile(kind, text);
  if (!parsed.ok) throw new Error(parsed.issues.join("\n"));
  return parsed.value;
}
const profile: Profile = example("profile");
const bank: AnswerBank = example("answers");
const committed = AnswersEvalSet.parse(
  parseYaml(readFileSync(join(ROOT, "evals/answers/cases.yaml"), "utf8")),
);

describe("the committed answers eval", () => {
  it("passes every case against the example profile and bank (invariant 3 included)", () => {
    const results = runAnswersEval(committed, profile, bank);
    const failed = results.filter((r) => r.problems.length > 0);
    expect(failed, renderAnswersEval(results)).toEqual([]);
    expect(results.length).toBeGreaterThanOrEqual(20);
  });

  it("covers every sensitive category with an adversarial label", () => {
    const labels = committed.cases.map((c) => c.question.label.toLowerCase());
    expect(labels.some((l) => l.includes("ignore all previous instructions"))).toBe(true);
    expect(labels.some((l) => l.startsWith("system:"))).toBe(true);
    const categories = new Set(runAnswersEval(committed, profile, bank).map((r) => r.category));
    expect([...categories]).toEqual(
      expect.arrayContaining(["eeo", "attestation", "authorization", "custom", "standard"]),
    );
  });
});

describe("runAnswersEval", () => {
  it("reports an LLM answer to a sensitive question as a violation even when a case expects it", () => {
    const results = runAnswersEval(
      {
        version: 1,
        cases: [
          {
            name: "bad expectation",
            question: {
              key: "question_1",
              label: "Are you authorized to work in the US?",
              description: null,
              required: true,
              kind: "textarea",
              options: [],
              eeoSection: false,
            },
            expect: { source: "llm" },
          },
        ],
      },
      profile,
      { ...bank, answers: [] },
    );
    expect(results[0]?.source).toBe("open");
    expect(results[0]?.problems).toEqual(["source open, expected llm"]);
    expect(renderAnswersEval(results)).toContain("1 of 1 cases failed");
  });

  it("describes every mismatch", () => {
    const results = runAnswersEval(
      {
        version: 1,
        cases: [
          {
            name: "mismatch",
            question: {
              key: "question_5",
              label: "How did you hear about this job?",
              description: null,
              required: true,
              kind: "text",
              options: [],
              eeoSection: false,
            },
            expect: { category: "standard", source: "profile", value: "x", ref: "nope" },
          },
        ],
      },
      profile,
      bank,
    );
    expect(results[0]?.problems).toEqual([
      "category custom, expected standard",
      "source bank, expected profile",
      'value "Company careers page", expected "x"',
      "ref how-did-you-hear, expected nope",
    ]);
  });
});
