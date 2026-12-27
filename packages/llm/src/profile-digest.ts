import type { Profile, SearchPreferences } from "@job-agent/core";

function period(start: string | undefined, end: string | null | undefined): string {
  if (start === undefined) return end ?? "";
  return `${start} – ${end ?? "present"}`;
}

/**
 * The whole profile as compact text with ids, every bullet included: a step that saw only part of it
 * would report the rest as missing. It goes without contact details (scoring doesn't need them and
 * the less personal data leaves the machine, the better). Deterministic for a given profile, so
 * it caches across a run.
 */
export function buildProfileDigest(profile: Profile): string {
  const lines: string[] = [];
  if (profile.basics.headline !== undefined) lines.push(`Headline: ${profile.basics.headline}`, "");

  if (profile.summaries.length > 0) {
    lines.push("## Summaries");
    for (const s of profile.summaries) lines.push(`- [${s.id}] ${s.text}`);
    lines.push("");
  }

  lines.push("## Experience (most recent first)");
  for (const role of profile.experience) {
    const where = role.location === undefined ? "" : `, ${role.location}`;
    lines.push(
      `### [${role.id}] ${role.title}, ${role.company} (${period(role.start, role.end)})${where}`,
    );
    for (const b of role.bullets) lines.push(`- [${b.id}] ${b.text}`);
    lines.push("");
  }

  if (profile.projects.length > 0) {
    lines.push("## Projects");
    for (const p of profile.projects) {
      lines.push(`### [${p.id}] ${p.name}`);
      for (const b of p.bullets) lines.push(`- [${b.id}] ${b.text}`);
    }
    lines.push("");
  }

  if (profile.education.length > 0) {
    lines.push("## Education");
    for (const e of profile.education) {
      const field = e.field === undefined ? "" : ` in ${e.field}`;
      const when = period(e.start, e.end);
      lines.push(
        `- [${e.id}] ${e.degree}${field}, ${e.institution}${when === "" ? "" : ` (${when})`}`,
      );
      for (const d of e.details) lines.push(`  - ${d}`);
    }
    lines.push("");
  }

  if (profile.skills.length > 0) {
    lines.push("## Skills");
    for (const group of profile.skills) lines.push(`- ${group.name}: ${group.skills.join(", ")}`);
    lines.push("");
  }

  if (profile.facts.length > 0) {
    lines.push("## Other facts");
    for (const f of profile.facts) lines.push(`- [${f.id}] ${f.text}`);
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

/** The search preferences the scoring step weighs, as text. */
export function buildPreferencesDigest(preferences: SearchPreferences): string {
  const { roles, locations, compensation, workAuthorization, scoring } = preferences;
  const lines = [
    `Target titles: ${roles.titles.join("; ")}`,
    roles.seniority.length > 0 ? `Target seniority: ${roles.seniority.join(", ")}` : null,
    `Remote work: ${locations.remote}` +
      (locations.remoteRegions.length > 0
        ? ` (remote roles must be open to ${locations.remoteRegions.join("/")})`
        : ""),
    locations.cities.length > 0
      ? `Acceptable hybrid/on-site locations: ${locations.cities.join("; ")}`
      : "Acceptable hybrid/on-site locations: none",
    compensation.minBaseSalary === undefined
      ? null
      : `Minimum base salary: ${compensation.currency} ${compensation.minBaseSalary.toLocaleString("en-US")}`,
    `Authorized to work in: ${workAuthorization.authorizedCountries.join(", ")}; ` +
      (workAuthorization.requiresSponsorship
        ? "needs visa sponsorship"
        : "does not need visa sponsorship"),
  ].filter((line): line is string => line !== null);
  if (scoring.guidance.length > 0) {
    lines.push(
      "",
      "Soft preferences, in the candidate's words (adjust the score, never deal-breakers):",
    );
    for (const g of scoring.guidance) lines.push(`- ${g}`);
  }
  return lines.join("\n");
}
