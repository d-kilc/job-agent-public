import { z } from "zod";
import { ApplicationStatus } from "./application.ts";
import { DiscoveryAts } from "./ats.ts";
import { LlmStepMeta } from "./evaluate.ts";
import { JobId } from "./job.ts";
import { IsoDateTime } from "./primitives.ts";

/**
 * Inbound email (docs/email.md, D-032). Emails are third-party text (invariant 6): they are
 * classified into a closed set of kinds and can only ever move an application along the few
 * transitions below, through `transition()`, never out of `submitting` and never into a retry.
 */

/** What an email is about (docs/email.md#what-we-need-from-email). */
export const EmailKind = z.enum([
  "confirmation",
  "verification_code",
  "rejection",
  "interview_request",
  "other",
]);
export type EmailKind = z.infer<typeof EmailKind>;

/** Who decided the kind: a deterministic rule, the LLM fallback, or nothing fired. */
export const ClassifiedBy = z.enum(["rules", "llm", "none"]);
export type ClassifiedBy = z.infer<typeof ClassifiedBy>;

/** How the email was tied to an application. */
export const MatchedBy = z.enum(["job_link", "company_title", "company", "user", "none"]);
export type MatchedBy = z.infer<typeof MatchedBy>;

/**
 * What processing did. Only a rules-classified, automatically matched email may change a status
 * (`status_changed`); everything else that would change one is a `suggested` change you apply
 * with one click (the manual-status endpoint, `actor: user`).
 */
export const InboxAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status_changed"), from: ApplicationStatus, to: ApplicationStatus }),
  z.object({ type: z.literal("suggested"), to: ApplicationStatus, why: z.string() }),
  z.object({ type: z.literal("code_stored") }),
  z.object({ type: z.literal("none"), why: z.string() }),
]);
export type InboxAction = z.infer<typeof InboxAction>;

/** Where an event sits: on an application's timeline, in the unmatched list, or dismissed. */
export const InboxPlacement = z.enum(["matched", "unmatched", "dismissed"]);
export type InboxPlacement = z.infer<typeof InboxPlacement>;

/** The longest excerpt of an email's text kept on the event (the raw mail expires at 90 days). */
export const EMAIL_EXCERPT_MAX = 2000;

/**
 * One classified inbound email. Text only: HTML is converted before anything is stored, and the
 * web app renders the excerpt as text, never as HTML.
 */
export const InboxEvent = z.object({
  /** The SES message id; also the raw object's name (`inbox/raw/<id>`). */
  id: z.string().min(1),
  receivedAt: IsoDateTime,
  /** The email's own date header, when it had a valid one. */
  sentAt: IsoDateTime.nullable(),
  fromAddress: z.string(),
  fromName: z.string().nullable(),
  subject: z.string(),
  excerpt: z.string().max(EMAIL_EXCERPT_MAX),
  kind: EmailKind,
  classifiedBy: ClassifiedBy,
  /** The rule that fired (`rejection:move-forward-other`, …), for tuning; null for the LLM. */
  rule: z.string().nullable(),
  /** The ATS whose mail servers sent it, when the sender domain says so. */
  ats: DiscoveryAts.nullable(),
  companyHint: z.string().nullable(),
  titleHint: z.string().nullable(),
  jobId: JobId.nullable(),
  matchedBy: MatchedBy,
  /** Applications that matched equally well when the match was ambiguous (left unmatched). */
  candidates: z.array(JobId).default([]),
  action: InboxAction,
  /** The LLM fallback's provenance, when it classified the email. */
  llm: LlmStepMeta.nullable().default(null),
  dismissedAt: IsoDateTime.nullable().default(null),
  /** When you linked it by hand (`matchedBy: user`). */
  linkedAt: IsoDateTime.nullable().default(null),
});
export type InboxEvent = z.infer<typeof InboxEvent>;

export function inboxPlacement(event: Pick<InboxEvent, "jobId" | "dismissedAt">): InboxPlacement {
  if (event.jobId !== null) return "matched";
  return event.dismissedAt === null ? "unmatched" : "dismissed";
}

/** How long a relayed code is kept (docs/data-model.md#retention). */
export const VERIFICATION_CODE_TTL_MINUTES = 15;

/**
 * An emailed security code, relayed to the runner during a submission. Codes are found only by
 * the deterministic pattern, never by the LLM. Short-lived (TTL).
 */
export const VerificationCode = z.object({
  messageId: z.string().min(1),
  receivedAt: IsoDateTime,
  code: z.string().min(4).max(12),
  ats: DiscoveryAts.nullable(),
  companyHint: z.string().nullable(),
  jobId: JobId.nullable(),
});
export type VerificationCode = z.infer<typeof VerificationCode>;

/** Sender domains of each ATS's notification mail (suffix match). */
export const ATS_SENDER_DOMAINS: Readonly<Record<DiscoveryAts, readonly string[]>> = {
  greenhouse: ["greenhouse-mail.io", "greenhouse.io"],
  lever: ["hire.lever.co", "lever.co"],
  ashby: ["ashbyhq.com"],
};

/** The ATS whose mail servers a sender address belongs to, or null. */
export function atsForSender(address: string): DiscoveryAts | null {
  const domain = address.toLowerCase().split("@").pop() ?? "";
  for (const [ats, domains] of Object.entries(ATS_SENDER_DOMAINS) as [
    DiscoveryAts,
    readonly string[],
  ][]) {
    if (domains.some((d) => domain === d || domain.endsWith(`.${d}`))) return ats;
  }
  return null;
}

/** The longest text the pipeline keeps from one email; the rest is dropped before classifying. */
export const EMAIL_TEXT_MAX = 50_000;

/**
 * One parsed inbound email, as the inbox handler hands it to the pipeline: text only (HTML was
 * converted, attachments dropped), with SES's message id and arrival time.
 */
export const InboundEmail = z.object({
  messageId: z.string().min(1),
  receivedAt: IsoDateTime,
  sentAt: IsoDateTime.nullable(),
  fromAddress: z.string(),
  fromName: z.string().nullable(),
  subject: z.string(),
  text: z.string().max(EMAIL_TEXT_MAX),
});
export type InboundEmail = z.infer<typeof InboundEmail>;
