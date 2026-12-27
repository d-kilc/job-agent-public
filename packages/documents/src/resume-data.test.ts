import { describe, expect, it } from "vitest";
import { exampleProfile, tailored } from "./__fixtures__/profile.ts";
import {
  UnknownIdError,
  buildCoverLetterData,
  buildResumeData,
  coverLetterFileName,
  displayUrl,
  formatLetterDate,
  formatPeriod,
} from "./resume-data.ts";

const profile = exampleProfile();

describe("buildResumeData", () => {
  it("copies the fixed facts from the profile by id and keeps the generated text", () => {
    const data = buildResumeData(profile, tailored);
    expect(data.title).toBe("Alex-Example-Resume");
    expect(data.contact).toMatchObject({
      name: "Alex Example",
      email: "alex@example.com",
      phone: "+1 555 0100",
      location: "Denver, CO",
    });
    expect(data.contact.links[0]).toEqual({
      label: "LinkedIn",
      url: "https://www.linkedin.com/in/alex-example",
      display: "linkedin.com/in/alex-example",
    });
    expect(data.summary).toBe("Backend engineer who builds payment systems.");
    expect(data.experience[0]).toMatchObject({
      title: "Senior Software Engineer",
      company: "Acme Payments",
      location: "Remote",
      period: "Mar 2022 – Present",
    });
    expect(data.experience[0]?.bullets).toHaveLength(2);
    expect(data.education[0]).toMatchObject({
      degree: "B.S. in Computer Science",
      institution: "State University",
      period: "May 2019",
    });
    expect(data.skills).toEqual([{ name: "Languages", skills: ["TypeScript", "Go"] }]);
  });

  it("refuses unknown ids", () => {
    expect(() =>
      buildResumeData(profile, {
        ...tailored,
        experience: [{ experienceId: "nowhere", bullets: [] }],
      }),
    ).toThrow(UnknownIdError);
  });
});

describe("buildCoverLetterData", () => {
  it("splits the letter into paragraphs with the recipient and date", () => {
    const data = buildCoverLetterData(
      profile,
      {
        paragraphs: [
          { text: "First.", sourceIds: [] },
          { text: "Second.", sourceIds: [] },
        ],
      },
      { companyName: "Acme", title: "Senior Backend Engineer" },
      new Date("2026-12-15T12:00:00Z"),
    );
    expect(data).toMatchObject({
      title: "Alex-Example-Cover-Letter",
      date: "December 15, 2026",
      recipient: { company: "Acme", role: "Senior Backend Engineer" },
      paragraphs: ["First.", "Second."],
    });
    expect(coverLetterFileName(profile)).toBe("Alex-Example-Cover-Letter.pdf");
  });
});

describe("formatting", () => {
  it("formats periods and urls", () => {
    expect(formatPeriod("2022-03", null)).toBe("Mar 2022 – Present");
    expect(formatPeriod("2019-08", "2022-02")).toBe("Aug 2019 – Feb 2022");
    expect(formatPeriod(undefined, "2019-05")).toBe("May 2019");
    expect(formatPeriod(undefined, undefined)).toBeNull();
    expect(displayUrl("https://www.github.com/alex/")).toBe("github.com/alex");
    expect(formatLetterDate(new Date("2026-01-02T00:00:00Z"))).toBe("January 2, 2026");
  });
});
