import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseConfigFile } from "./config.ts";
import {
  profileSources,
  downloadFileName,
  resumeFileName,
  resumePageLimit,
  yearsOfExperience,
  type Profile,
} from "./profile.ts";

function exampleProfile(): Profile {
  const text = readFileSync(
    new URL("../../../profile/profile.example.yaml", import.meta.url),
    "utf8",
  );
  const parsed = parseConfigFile("profile", text);
  if (!parsed.ok) throw new Error(parsed.issues.join("\n"));
  return parsed.value;
}

describe("profileSources", () => {
  it("indexes every citable entry with its section and parent", () => {
    const sources = profileSources(exampleProfile());
    expect(sources.get("acme-ledger-rewrite")).toMatchObject({
      section: "experience",
      parentId: "acme-payments",
    });
    expect(sources.get("acme-payments")?.text).toBe("Senior Software Engineer, Acme Payments");
    expect(sources.get("proj-budget-cli-users")?.parentId).toBe("proj-budget-cli");
    expect(sources.get("summary-platform")?.section).toBe("summary");
    expect(sources.get("fact-relocation")?.section).toBe("fact");
    expect(sources.get("edu-state")?.section).toBe("education");
    expect(sources.has("nope")).toBe(false);
  });
});

describe("experience length", () => {
  const profile = exampleProfile();

  it("counts from the earliest start", () => {
    expect(yearsOfExperience(profile, new Date("2026-12-15T00:00:00Z"))).toBeCloseTo(7.5, 1);
  });

  it("allows one page up to ten years and two beyond", () => {
    expect(resumePageLimit(profile, new Date("2026-12-15T00:00:00Z"))).toBe(1);
    expect(resumePageLimit(profile, new Date("2031-12-15T00:00:00Z"))).toBe(2);
  });
});

describe("downloadFileName", () => {
  const profile = exampleProfile();

  it("joins the name and the job title with underscores", () => {
    expect(
      downloadFileName(profile, "Senior Software Engineer, Frontend (Platform)", "resume"),
    ).toBe("Alex_Example_Senior_Software_Engineer_Frontend_Platform.pdf");
    expect(downloadFileName(profile, "Staff Engineer", "cover_letter")).toBe(
      "Alex_Example_Staff_Engineer_Cover_Letter.pdf",
    );
  });

  it("stays plain ASCII and short, whatever the posting is called", () => {
    const name = downloadFileName(profile, `Ingénieur "R&D"\r\n/ ${"x".repeat(300)}`, "resume");
    expect(name).toMatch(/^Alex_Example_Ingenieur_R_D_x+\.pdf$/);
    expect(name.length).toBeLessThan(130);
    expect(downloadFileName(profile, "工程师", "resume")).toBe("Alex_Example.pdf");
  });
});

describe("resumeFileName", () => {
  it("is First-Last-Resume.pdf without accents or punctuation", () => {
    expect(resumeFileName(exampleProfile())).toBe("Alex-Example-Resume.pdf");
    const accented = {
      ...exampleProfile(),
      basics: { ...exampleProfile().basics, name: "Zoë O'Neil" },
    };
    expect(resumeFileName(accented)).toBe("Zoe-ONeil-Resume.pdf");
  });
});
