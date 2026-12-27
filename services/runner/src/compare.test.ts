import type { FillPlan, FormQuestions } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import type { FormSnapshot, SnapshotField } from "./adapters/types.ts";
import { compareForm } from "./compare.ts";

const field = (overrides: Partial<SnapshotField> & { key: string }): SnapshotField => ({
  label: overrides.key,
  kind: "text",
  required: true,
  options: [],
  derived: false,
  ...overrides,
});

const snapshot = (fields: SnapshotField[]): FormSnapshot => ({
  url: "https://job-boards.greenhouse.io/acme/jobs/1",
  fields,
});

const live = snapshot([
  field({ key: "first_name" }),
  field({ key: "resume", kind: "file" }),
  field({ key: "question_1", kind: "select", options: ["Yes", "No"] }),
  field({ key: "question_2", kind: "textarea", required: false }),
  field({ key: "country", kind: "select", options: ["United States"], derived: true }),
]);

const questions: FormQuestions = {
  jobId: "greenhouse:acme:1",
  source: "api",
  fetchedAt: "2026-12-15T12:00:00Z",
  hash: "h",
  questions: [
    {
      key: "question_1",
      label: "Relocate?",
      description: null,
      required: true,
      kind: "select",
      options: [
        { label: "Yes", value: "1" },
        { label: "No", value: "0" },
      ],
      category: "custom",
      maxLength: null,
    },
  ],
};

const plan: FillPlan = [
  {
    fieldKey: "first_name",
    label: "First Name",
    kind: "text",
    required: true,
    value: "Jordan",
    document: null,
  },
  {
    fieldKey: "resume",
    label: "Resume",
    kind: "file",
    required: true,
    value: "resume",
    document: "resume",
  },
  {
    fieldKey: "question_1",
    label: "Relocate?",
    kind: "select",
    required: true,
    value: "0",
    document: null,
  },
];

describe("compareForm", () => {
  it("accepts the reviewed form: required fields planned, options present, derived fields ignored", () => {
    expect(compareForm(live, questions, plan)).toEqual({ ok: true });
    // Without the reviewed questions the option is compared by its raw value.
    const byValue = plan.map((item) =>
      item.fieldKey === "question_1" ? { ...item, value: "no" } : item,
    );
    expect(compareForm(live, null, byValue)).toEqual({ ok: true });
  });

  it("flags a new required field the plan does not cover", () => {
    const changed = snapshot([...live.fields, field({ key: "question_9" })]);
    expect(compareForm(changed, questions, plan)).toEqual({
      ok: false,
      fieldKeys: ["question_9"],
      reasons: ["required field question_9 is not in the plan"],
    });
    // An optional new field is fine: the plan simply leaves it empty.
    const optional = snapshot([...live.fields, field({ key: "question_9", required: false })]);
    expect(compareForm(optional, questions, plan)).toEqual({ ok: true });
  });

  it("flags a planned field that vanished, changed kind, or lost its option", () => {
    const gone = snapshot(live.fields.filter((f) => f.key !== "resume"));
    expect(compareForm(gone, questions, plan)).toMatchObject({
      ok: false,
      fieldKeys: ["resume"],
    });
    const kind = snapshot(
      live.fields.map((f) => (f.key === "question_1" ? { ...f, kind: "text" as const } : f)),
    );
    expect(compareForm(kind, questions, plan)).toMatchObject({
      ok: false,
      reasons: ["field question_1 is now a text, the plan has a select"],
    });
    const options = snapshot(
      live.fields.map((f) => (f.key === "question_1" ? { ...f, options: ["Yes", "Maybe"] } : f)),
    );
    expect(compareForm(options, questions, plan)).toMatchObject({
      ok: false,
      reasons: ["field question_1 no longer offers the planned option"],
    });
  });

  it("treats text and textarea as the same input, and unread options as unknown rather than missing", () => {
    const textarea = snapshot(
      live.fields.map((f) => (f.key === "first_name" ? { ...f, kind: "textarea" as const } : f)),
    );
    expect(compareForm(textarea, questions, plan)).toEqual({ ok: true });
    const unread = snapshot(
      live.fields.map((f) => (f.key === "question_1" ? { ...f, options: [] } : f)),
    );
    expect(compareForm(unread, questions, plan)).toEqual({ ok: true });
  });
});
