import { describe, expect, it } from "vitest";
import { exampleProfile, tailored } from "./__fixtures__/profile.ts";
import { pdfText, pdfTitle } from "./pdf.ts";
import { renderDocument } from "./render.ts";
import { buildCoverLetterData, buildResumeData } from "./resume-data.ts";
import { findTypst } from "./typst.ts";

const typst = findTypst();
const profile = exampleProfile();

/** Each heading, every bullet and the name must appear in reading order (docs/documents.md#tests). */
function expectInOrder(text: string, parts: string[]): void {
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    expect(at, `"${part}" after offset ${String(from)}`).toBeGreaterThanOrEqual(0);
    from = at + part.length;
  }
}

describe.skipIf(typst === null)("renderDocument (needs the typst binary)", () => {
  it("renders a one-page, text-extractable resume with the fixed title", async () => {
    const data = buildResumeData(profile, tailored);
    const { pdf, pages } = await renderDocument("resume", data, { typst: typst ?? undefined });
    expect(pages).toBe(1);
    expect(await pdfTitle(pdf)).toBe("Alex-Example-Resume");
    const text = (await pdfText(pdf)).replace(/\s+/g, " ");
    expectInOrder(text, [
      "Alex Example",
      "alex@example.com",
      "SUMMARY",
      "Backend engineer who builds payment systems.",
      "EXPERIENCE",
      "Senior Software Engineer",
      "Acme Payments",
      "Mar 2022 – Present",
      ...(data.experience[0]?.bullets ?? []),
      ...(data.experience[1]?.bullets ?? []),
      "PROJECTS",
      "EDUCATION",
      "B.S. in Computer Science",
      "SKILLS",
      "Languages: TypeScript, Go",
    ]);
  });

  it("renders the cover letter", async () => {
    const data = buildCoverLetterData(
      profile,
      {
        paragraphs: [
          { text: "I'd like to work on Acme's ledger.", sourceIds: [] },
          {
            text: "At Acme Payments I led the ledger rewrite.",
            sourceIds: ["acme-ledger-rewrite"],
          },
        ],
      },
      { companyName: "Acme", title: "Senior Backend Engineer" },
      new Date("2026-12-15T12:00:00Z"),
    );
    const { pdf, pages } = await renderDocument("cover_letter", data, {
      typst: typst ?? undefined,
    });
    expect(pages).toBe(1);
    expect(await pdfTitle(pdf)).toBe("Alex-Example-Cover-Letter");
    const text = (await pdfText(pdf)).replace(/\s+/g, " ");
    expectInOrder(text, [
      "Alex Example",
      "December 15, 2026",
      "Senior Backend Engineer at Acme",
      "Dear Acme hiring team,",
      "I'd like to work on Acme's ledger.",
      "At Acme Payments I led the ledger rewrite.",
      "Sincerely,",
      "Alex Example",
    ]);
  });

  it("reports a template error instead of hanging", async () => {
    const data = buildResumeData(profile, tailored);
    await expect(
      renderDocument("resume", data, { typst: typst ?? undefined, templatesDir: "/nonexistent" }),
    ).rejects.toThrow();
  });
});

describe("findTypst", () => {
  it("prefers the explicit path, then TYPST_PATH, then the layer and repo copies", () => {
    const seen: string[] = [];
    const found = findTypst({
      explicit: "/x/typst",
      env: { TYPST_PATH: "/y/typst", PATH: "/usr/bin" },
      cwd: "/",
      isExecutable: (p) => {
        seen.push(p);
        return p === "/usr/bin/typst";
      },
    });
    expect(found).toBe("/usr/bin/typst");
    expect(seen.slice(0, 3)).toEqual(["/x/typst", "/y/typst", "/opt/bin/typst"]);
  });

  it("returns null when nothing is executable", () => {
    expect(findTypst({ env: { PATH: "" }, cwd: "/", isExecutable: () => false })).toBeNull();
  });
});
