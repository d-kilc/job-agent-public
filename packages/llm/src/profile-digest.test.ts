import { describe, expect, it } from "vitest";
import { examplePreferences, exampleProfile } from "./__fixtures__/example.ts";
import { buildPreferencesDigest, buildProfileDigest } from "./profile-digest.ts";

describe("buildProfileDigest", () => {
  const digest = buildProfileDigest(exampleProfile());

  it("carries every citable id so the model can ground strengths in the profile", () => {
    const profile = exampleProfile();
    for (const id of [
      ...profile.summaries.map((s) => s.id),
      ...profile.experience.flatMap((e) => [e.id, ...e.bullets.map((b) => b.id)]),
      ...profile.projects.map((p) => p.id),
      ...profile.education.map((e) => e.id),
      ...profile.facts.map((f) => f.id),
    ]) {
      expect(digest).toContain(`[${id}]`);
    }
  });

  it("shows every bullet of a long role, so nothing in the profile is scored as missing", () => {
    const profile = exampleProfile();
    const role = profile.experience[0];
    if (role === undefined) throw new Error("the example profile has no experience");
    role.bullets = Array.from({ length: 13 }, (_, i) => ({
      id: `long-role-${String(i)}`,
      text: `Did thing ${String(i)}.`,
      tags: [],
    }));
    const long = buildProfileDigest(profile);
    for (const b of role.bullets) expect(long).toContain(`[${b.id}]`);
  });

  it("leaves contact details out", () => {
    const { basics } = exampleProfile();
    expect(digest).not.toContain(basics.name);
    expect(digest).not.toContain(basics.email);
    expect(digest).not.toContain(basics.phone ?? "never");
    for (const link of basics.links) expect(digest).not.toContain(link.url);
  });

  it("is deterministic (prompt caching depends on a byte-identical prefix)", () => {
    expect(buildProfileDigest(exampleProfile())).toBe(digest);
  });

  it("shows current roles as present and keeps the profile's order", () => {
    expect(digest).toContain("(2022-03 – present)");
    expect(digest.indexOf("[acme-payments]")).toBeLessThan(digest.indexOf("[initech]"));
  });
});

describe("buildPreferencesDigest", () => {
  it("states the hard preferences and lists the guidance lines as soft", () => {
    const text = buildPreferencesDigest(examplePreferences());
    expect(text).toContain("Target titles: software engineer; backend engineer; platform engineer");
    expect(text).toContain("Remote work: preferred (remote roles must be open to US)");
    expect(text).toContain("Minimum base salary: USD 150,000");
    expect(text).toContain("does not need visa sponsorship");
    expect(text).toContain("never deal-breakers");
    expect(text).toContain("- Prefer product companies to consulting firms.");
  });
});
