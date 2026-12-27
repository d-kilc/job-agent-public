import { describe, expect, it } from "vitest";
import { answerFromOpenQuestion, openQuestionId } from "./answers.ts";

describe("openQuestionId", () => {
  const base = {
    label: "How many years of experience do you have with Go?",
    kind: "number" as const,
    options: [],
  };

  it("is the same for the same question however the form punctuates it", () => {
    expect(
      openQuestionId({ ...base, label: "how many years of experience do you have with go" }),
    ).toBe(openQuestionId(base));
  });

  it("ignores option order and option values, but not the option labels", () => {
    const yesNo = {
      label: "Willing to relocate?",
      kind: "select" as const,
      options: [
        { label: "Yes", value: "1" },
        { label: "No", value: "0" },
      ],
    };
    const reordered = { ...yesNo, options: [...yesNo.options].reverse() };
    const revalued = {
      ...yesNo,
      options: yesNo.options.map((o) => ({ ...o, value: `v-${o.value}` })),
    };
    expect(openQuestionId(reordered)).toBe(openQuestionId(yesNo));
    expect(openQuestionId(revalued)).toBe(openQuestionId(yesNo));
    expect(
      openQuestionId({ ...yesNo, options: [...yesNo.options, { label: "Maybe", value: "2" }] }),
    ).not.toBe(openQuestionId(yesNo));
  });

  it("differs by kind", () => {
    expect(openQuestionId({ ...base, kind: "text" })).not.toBe(openQuestionId(base));
  });
});

describe("answerFromOpenQuestion", () => {
  it("builds a bank entry matched by the exact label with the kind the field needs", () => {
    expect(
      answerFromOpenQuestion({ id: "abc", label: " Willing to relocate? ", kind: "select" }, "Yes"),
    ).toEqual({ id: "q-abc", match: ["Willing to relocate?"], answer: "Yes", kind: "choice" });
    expect(
      answerFromOpenQuestion({ id: "d", label: "Years with Go", kind: "number" }, "4").kind,
    ).toBe("number");
    expect(
      answerFromOpenQuestion({ id: "e", label: "Notice period", kind: "text" }, "4 weeks").kind,
    ).toBe("text");
  });
});
