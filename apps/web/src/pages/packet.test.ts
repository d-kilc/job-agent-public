import { toJobRecord } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { makeJob, makeQuestion, makeRevision } from "../test/fake-api.tsx";
import { answerText, buildPacket } from "./packet.ts";

describe("buildPacket", () => {
  it("lists every answer with its label in form order, names uploads, and ends with the letter", () => {
    const job = makeJob();
    const questions = [
      makeQuestion({ key: "cover_letter_text", label: "Cover Letter", category: "cover_letter" }),
      makeQuestion(),
      makeQuestion({
        key: "resume",
        label: "Resume/CV",
        kind: "file",
        category: "resume",
      }),
      makeQuestion({
        key: "question_2",
        label: "Are you willing to relocate?",
        kind: "select",
        options: [{ label: "Yes, anywhere", value: "yes" }],
      }),
    ];
    const revision = makeRevision(job.id, 1, {
      answers: [
        ...makeRevision(job.id, 1).answers,
        {
          key: "resume",
          value: "Alex-Example-Resume.pdf",
          source: "document",
          sourceIds: [],
          ref: null,
        },
        { key: "question_2", value: "yes", source: "bank", sourceIds: [], ref: "relocate" },
      ],
    });
    const packet = buildPacket(toJobRecord(job), revision, questions);
    expect(packet.lines.map((l) => `${l.label}: ${l.value}`)).toEqual([
      "Cover Letter: I would like to join Acme.\n\nAt Acme Payments I led the ledger rewrite.",
      "Why Acme?: Because of the payments work.",
      "Resume/CV: (upload Alex-Example-Resume.pdf)",
      "Are you willing to relocate?: Yes, anywhere",
    ]);
    expect(packet.text.split("\n")[0]).toBe("Senior Software Engineer at Acme");
    expect(packet.text).toContain("Apply: https://boards.greenhouse.io/acme/jobs/1001#app");
    expect(packet.text.trimEnd().endsWith("At Acme Payments I led the ledger rewrite.")).toBe(true);
  });

  it("renders multiselect values as labels separated by semicolons and null as empty", () => {
    const question = makeQuestion({
      kind: "multiselect",
      options: [
        { label: "Go", value: "go" },
        { label: "Rust", value: "rust" },
      ],
    });
    expect(answerText(["go", "rust"], question)).toBe("Go; Rust");
    expect(answerText(null)).toBe("");
    expect(answerText("plain")).toBe("plain");
  });
});
