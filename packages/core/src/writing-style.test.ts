import { describe, expect, it } from "vitest";
import { bannedPunctuation, punctuationProblem } from "./writing-style.ts";

describe("bannedPunctuation", () => {
  it("finds colons, em dashes and their stand-ins", () => {
    expect(bannedPunctuation("I bring one thing: focus.")).toEqual(["a colon"]);
    expect(bannedPunctuation("See https://example.com")).toEqual(["a colon"]);
    expect(bannedPunctuation("I led the work — and shipped it.")).toEqual(["an em dash"]);
    expect(bannedPunctuation("I led it—alone.")).toEqual(["an em dash"]);
    expect(bannedPunctuation("I led it -- alone.")).toEqual(["an em dash"]);
    expect(bannedPunctuation("I led it – alone.")).toEqual(["a dash used as punctuation"]);
    expect(bannedPunctuation("I led it - alone.")).toEqual(["a dash used as punctuation"]);
    expect(bannedPunctuation("Two things: speed — and care.")).toEqual(["a colon", "an em dash"]);
  });

  it("leaves hyphenated words, ranges and list bullets alone", () => {
    for (const text of [
      "I led a 6-person full-stack team; it cut effort by 60-70%.",
      "Effort fell 60–70%.",
      "What I did.\n- Built it\n- Shipped it",
    ]) {
      expect(bannedPunctuation(text), text).toEqual([]);
      expect(punctuationProblem(text), text).toBeNull();
    }
  });
});
