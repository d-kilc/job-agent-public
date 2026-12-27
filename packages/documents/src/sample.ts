import type { CoverLetter, TailoredResume } from "@job-agent/core";

/**
 * Fictional sample documents for the example profile: the render tests and `ja render` use
 * them to iterate on the templates without anyone's real data (invariant 5).
 */

/** A tailored resume built from the example profile's ids (profile/profile.example.yaml). */
export const SAMPLE_TAILORED_RESUME: TailoredResume = {
  summary: {
    text: "Backend engineer who builds payment systems.",
    sourceIds: ["summary-platform"],
  },
  experience: [
    {
      experienceId: "acme-payments",
      bullets: [
        {
          text: "Led the ledger rewrite, cutting p99 from 900ms to 120ms.",
          sourceIds: ["acme-ledger-rewrite"],
        },
        { text: "Added idempotency keys to the payments API.", sourceIds: ["acme-idempotency"] },
      ],
    },
    {
      experienceId: "initech",
      bullets: [
        { text: "Built the CI pipeline.", sourceIds: ["initech-ci"] },
        { text: "Migrated services to AWS.", sourceIds: ["initech-aws-migration"] },
      ],
    },
  ],
  projects: [
    {
      projectId: "proj-budget-cli",
      bullets: [{ text: "Grew the CLI to its users.", sourceIds: ["proj-budget-cli-users"] }],
    },
  ],
  skills: [
    { name: "Languages", skills: ["TypeScript", "Go"] },
    { name: "Empty", skills: [] },
  ],
  educationIds: ["edu-state"],
  requirementsAddressed: ["TypeScript"],
};

export const SAMPLE_COVER_LETTER: CoverLetter = {
  paragraphs: [
    {
      text: "I am writing to apply for the Senior Software Engineer role at Acme. Payments infrastructure is where I have spent most of my career, and the ledger work your posting describes is close to what I led most recently.",
      sourceIds: [],
    },
    {
      text: "At Acme Payments I led the ledger rewrite that cut p99 latency from 900ms to 120ms, and I added idempotency keys to the payments API so retries never double-charged a customer.",
      sourceIds: ["acme-ledger-rewrite", "acme-idempotency"],
    },
    {
      text: "I would welcome the chance to talk about how that experience applies to your team.",
      sourceIds: [],
    },
  ],
};
