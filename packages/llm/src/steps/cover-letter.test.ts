import { describe, expect, it } from "vitest";
import { fakeCaller, now, reply } from "../__fixtures__/caller.ts";
import { exampleJob, exampleProfile } from "../__fixtures__/example.ts";
import { COVER_LETTER_PROMPT_VERSION } from "../prompts/cover-letter.ts";
import { validateCoverLetterOutput, writeCoverLetter } from "./cover-letter.ts";

const profile = exampleProfile();
const good = {
  paragraphs: [
    { text: "Acme's ledger work is why I'm applying.", sourceIds: [] },
    { text: "At Acme I rewrote the ledger.", sourceIds: ["acme-ledger-rewrite"] },
  ],
};

describe("writeCoverLetter", () => {
  it("returns the letter with provenance and caches the profile block", async () => {
    const { call, requests } = fakeCaller([reply(good)]);
    const result = await writeCoverLetter({ call, now }, { profile, job: exampleJob(), fit: null });
    expect(result.output).toEqual(good);
    expect(result.promptVersion).toBe(COVER_LETTER_PROMPT_VERSION);
    expect(requests[0]?.effort).toBe("high");
    expect(requests[0]?.system.map((b) => b.cache)).toEqual([true, true]);
  });

  it("asks once for a rewrite without colons or em dashes, then leaves it to the pipeline check", async () => {
    const dashed = {
      paragraphs: [{ text: "One thing stands out: the ledger \u2014 all of it.", sourceIds: [] }],
    };
    const fixed = fakeCaller([reply(dashed), reply(good)]);
    const result = await writeCoverLetter(
      { call: fixed.call, now },
      { profile, job: exampleJob(), fit: null },
    );
    expect(result).toMatchObject({ output: good, attempts: 2 });
    expect(fixed.requests[1]?.messages.at(-1)?.content).toContain(
      "paragraphs[0]: uses a colon and an em dash",
    );

    const stubborn = fakeCaller([reply(dashed), reply(dashed)]);
    const kept = await writeCoverLetter(
      { call: stubborn.call, now },
      { profile, job: exampleJob(), fit: null },
    );
    expect(kept.output).toEqual(dashed);
  });

  it("rejects unknown source ids and empty letters", () => {
    const bad = { paragraphs: [{ text: "x", sourceIds: ["nope"] }] };
    expect(validateCoverLetterOutput(bad, profile)).toEqual({
      ok: false,
      issues: ['paragraphs[0]: unknown id "nope"'],
    });
    expect(validateCoverLetterOutput({ paragraphs: [] }, profile).ok).toBe(false);
  });
});
