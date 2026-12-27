import type { CoverLetter, FidelityCheckId, TailoredResume } from "@job-agent/core";
import { describe, expect, it } from "vitest";
import { exampleProfile } from "../__fixtures__/profile.ts";
import {
  checkAnswers,
  checkCoverLetter,
  checkPageLimit,
  checkResume,
  selfReference,
  profileHasSkill,
} from "./checks.ts";

const profile = exampleProfile();

/** A resume that keeps every rule, built from the example profile's ids. */
function goodResume(): TailoredResume {
  return {
    summary: {
      text: "Backend engineer with six years building payment systems in TypeScript and Go.",
      sourceIds: ["summary-platform"],
    },
    experience: [
      {
        experienceId: "acme-payments",
        bullets: [
          {
            text: "Led the double-entry ledger rewrite, cutting p99 write latency from 900ms to 120ms.",
            sourceIds: ["acme-ledger-rewrite"],
          },
          {
            text: "Designed idempotency keys for the payouts API, ending about 40 duplicate payouts a month.",
            sourceIds: ["acme-idempotency"],
          },
        ],
      },
      {
        experienceId: "initech",
        bullets: [
          {
            text: "Cut CI time from 40 to 12 minutes with a parallel test suite and cached Docker layers.",
            sourceIds: ["initech-ci"],
          },
          {
            text: "Moved 14 services from on-prem VMs to AWS ECS with zero downtime.",
            sourceIds: ["initech-aws-migration"],
          },
        ],
      },
    ],
    projects: [
      {
        projectId: "proj-budget-cli",
        bullets: [
          {
            text: "Built an open-source budgeting CLI in Go (about 1,200 GitHub stars).",
            sourceIds: ["proj-budget-cli-users"],
          },
        ],
      },
    ],
    skills: [
      { name: "Languages", skills: ["TypeScript", "Go", "SQL"] },
      { name: "Infrastructure", skills: ["AWS", "PostgreSQL", "Docker"] },
    ],
    educationIds: ["edu-state"],
    requirementsAddressed: ["TypeScript", "payments"],
  };
}

const checks = (issues: { check: FidelityCheckId }[]) => issues.map((i) => i.check);

describe("checkResume", () => {
  it("passes a resume that cites real sources and keeps every number", () => {
    expect(checkResume(goodResume(), profile)).toEqual([]);
  });

  it("rejects a number that is not in the cited source", () => {
    const resume = goodResume();
    const bullet = resume.experience[0]?.bullets[0];
    if (bullet) bullet.text = "Led the ledger rewrite, cutting p99 latency by 87%.";
    const issues = checkResume(resume, profile);
    expect(issues).toEqual([
      expect.objectContaining({
        check: "number_not_in_source",
        path: "experience[0].bullets[0]",
        message: expect.stringContaining("87%") as string,
      }),
    ]);
  });

  it("rejects an achievement moved to another role", () => {
    const resume = goodResume();
    resume.experience[1]?.bullets.push({
      text: "Led the ledger rewrite.",
      sourceIds: ["acme-ledger-rewrite"],
    });
    expect(checks(checkResume(resume, profile))).toEqual(["source_outside_section"]);
  });

  it("rejects unknown ids of every kind", () => {
    const resume = goodResume();
    resume.summary = { text: "Engineer.", sourceIds: ["nope"] };
    resume.experience.push({ experienceId: "ghost-corp", bullets: [] });
    resume.projects.push({ projectId: "ghost-project", bullets: [] });
    resume.educationIds.push("ghost-school");
    resume.experience[0]?.bullets.push({ text: "Did a thing.", sourceIds: ["ghost-bullet"] });
    expect(checks(checkResume(resume, profile)).sort()).toEqual(
      [
        "unknown_source",
        "unknown_experience",
        "unknown_project",
        "unknown_education",
        "unknown_source",
      ].sort(),
    );
  });

  it("requires every experience in the profile's order", () => {
    const dropped = goodResume();
    dropped.experience.pop();
    expect(checks(checkResume(dropped, profile))).toEqual(["missing_experience"]);

    const reordered = goodResume();
    reordered.experience.reverse();
    expect(checks(checkResume(reordered, profile))).toEqual(["experience_order"]);
  });

  it("limits bullets per role to 2–5, or fewer when the role has fewer", () => {
    const resume = goodResume();
    resume.experience[1]?.bullets.pop();
    const issues = checkResume(resume, profile);
    expect(checks(issues)).toEqual(["bullet_count"]);
    // The message names the role, so the regeneration feedback says which one to fix.
    expect(issues[0]?.message).toMatch(/^experience "[^"]+" has 1 bullets; expected 2–5/);
    // The project has a single source bullet, so one bullet is fine there.
    expect(checkResume(goodResume(), profile)).toEqual([]);
  });

  it("rejects skills the profile doesn't have, but accepts ones in bullet text or tags", () => {
    const resume = goodResume();
    resume.skills.push({ name: "Other", skills: ["Kubernetes", "Postgres", "ECS", "C++"] });
    const issues = checkResume(resume, profile);
    expect(issues.map((i) => i.message)).toEqual([
      '"Kubernetes" is not in the profile',
      '"C++" is not in the profile',
    ]);
    expect(profileHasSkill(profile, "leadership")).toBe(true); // a bullet tag
    expect(profileHasSkill(profile, "ecs")).toBe(true); // in bullet text
  });

  it("flags over-long text and summaries that cite bullets instead of summaries or facts", () => {
    const resume = goodResume();
    resume.summary = { text: "x".repeat(601), sourceIds: ["acme-ledger-rewrite"] };
    expect(checks(checkResume(resume, profile)).sort()).toEqual(
      ["source_outside_section", "text_too_long"].sort(),
    );
  });

  it("lets a bullet mention the role's own years", () => {
    const resume = goodResume();
    const bullet = resume.experience[0]?.bullets[0];
    if (bullet) bullet.text = "Since 2022, led the ledger rewrite (p99 from 900ms to 120ms).";
    expect(checkResume(resume, profile)).toEqual([]);
  });
});

describe("checkCoverLetter", () => {
  const words = (n: number) => Array.from({ length: n }, () => "lorem").join(" ");
  const letter = (): CoverLetter => ({
    paragraphs: [
      { text: `Acme's ledger work is why I'm applying. ${words(60)}`, sourceIds: [] },
      {
        text: `I led a ledger rewrite that cut p99 write latency from 900ms to 120ms. ${words(60)}`,
        sourceIds: ["acme-ledger-rewrite"],
      },
      { text: `I'd welcome a conversation. ${words(60)}`, sourceIds: ["fact-relocation"] },
    ],
  });
  const posting = { postingText: "Acme processes 3 million payments a day." };

  it("passes a letter whose numbers come from the sources or the posting", () => {
    const ok = letter();
    ok.paragraphs[0] = {
      text: `Acme processes 3 million payments a day, which is why I'm applying. ${words(60)}`,
      sourceIds: [],
    };
    expect(checkCoverLetter(ok, profile, posting)).toEqual([]);
  });

  it("rejects invented numbers and unknown sources, and enforces the word count", () => {
    const bad = letter();
    bad.paragraphs[1] = { text: "I saved $5M.", sourceIds: ["acme-ledger-rewrite", "nope"] };
    bad.paragraphs.pop();
    expect(checks(checkCoverLetter(bad, profile, posting)).sort()).toEqual(
      ["number_not_in_source", "unknown_source", "word_count"].sort(),
    );
  });
});

describe("checkAnswers", () => {
  const question = {
    key: "question_4",
    label: "Why Acme?",
    description: null,
    required: true,
    kind: "textarea" as const,
    options: [],
    category: "custom" as const,
    maxLength: 50,
  };

  it("checks only LLM answers, against their sources, the posting and the field's limit", () => {
    const issues = checkAnswers(
      [
        {
          key: "question_4",
          value: "x".repeat(60),
          source: "llm",
          sourceIds: ["summary-platform"],
          ref: null,
        },
        { key: "email", value: "123 numbers", source: "profile", sourceIds: [], ref: null },
      ],
      [question],
      profile,
      { postingText: "" },
    );
    expect(issues).toEqual([
      expect.objectContaining({ check: "text_too_long", path: "answers.question_4" }),
    ]);
  });
});

describe("banned punctuation", () => {
  it("fails letters and drafted answers, never the answers you wrote", () => {
    const text = "My reason: the ledger \u2014 all of it.";
    const context = { postingText: "" };
    const letter = checkCoverLetter({ paragraphs: [{ text, sourceIds: [] }] }, profile, context);
    expect(letter).toContainEqual(
      expect.objectContaining({ check: "banned_punctuation", path: "paragraphs[0]" }),
    );
    const answer = { key: "question_4", value: text, sourceIds: [], ref: null };
    expect(checks(checkAnswers([{ ...answer, source: "llm" }], [], profile, context))).toEqual([
      "banned_punctuation",
    ]);
    expect(checkAnswers([{ ...answer, source: "bank" }], [], profile, context)).toEqual([]);
  });
});

describe("selfReference", () => {
  it("catches text written about the candidate rather than by them", () => {
    for (const text of [
      "My profile doesn't include my name, so I'll fill in my preferred first name before submitting.",
      "The candidate has led teams of six.",
      "Based on the profile, I have five years of React.",
      "I am excited to join [Company].",
      "As an AI, I can't know this.",
      "My resume doesn\u2019t mention Kafka.",
    ]) {
      expect(selfReference(text), text).not.toBeNull();
    }
  });

  it("leaves ordinary first-person answers alone", () => {
    for (const text of [
      "I led a 6-person team that shipped an agentic assistant on AWS Bedrock.",
      "My LinkedIn profile has more detail on the Tyler work.",
      "I built risk scoring that classifies each shipment's risk profile.",
      "I shipped a large language model assistant as an AI engineer.",
      "I scored match candidates for entity resolution.",
      "I'd add value by pairing engineering with client work.",
      "I'm a strong candidate for this role because I've owned delivery end to end.",
    ]) {
      expect(selfReference(text), text).toBeNull();
    }
  });

  it("is reported on answers and cover-letter paragraphs", () => {
    const answerIssues = checkAnswers(
      [
        {
          key: "question_4",
          value: "Not in my profile.",
          source: "llm",
          sourceIds: [],
          ref: null,
        },
      ],
      [],
      profile,
      { postingText: "" },
    );
    expect(checks(answerIssues)).toEqual(["self_reference"]);
    const letterIssues = checkCoverLetter(
      { paragraphs: [{ text: "Dear [Hiring Manager],", sourceIds: [] }] },
      profile,
      { postingText: "" },
    );
    expect(checks(letterIssues)).toContain("self_reference");
  });
});

describe("checkPageLimit", () => {
  it("reports only when the rendered PDF is longer than allowed", () => {
    expect(checkPageLimit(1, 1)).toEqual([]);
    expect(checks(checkPageLimit(2, 1))).toEqual(["page_limit"]);
  });
});
