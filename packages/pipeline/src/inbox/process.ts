import {
  EMAIL_EXCERPT_MAX,
  atsForSender,
  attemptMayHaveSubmitted,
  isoDay,
  transition,
  type Application,
  type ClassifiedBy,
  type EmailKind,
  type InboundEmail,
  type InboxAction,
  type InboxEvent,
  type JobId,
  type LlmStepResult,
  type SubmissionAttempt,
} from "@job-agent/core";
import { checkBudget } from "@job-agent/llm";
import type { Store } from "@job-agent/store";
import { silentLogger, type StageLogger } from "../log.ts";
import { classifyByRules, extractHints, type EmailHints } from "./classify.ts";
import { matchEmail, type EmailMatch } from "./match.ts";

/** What the LLM fallback returns: a kind and hints, never a code (codes come only from the rules). */
export interface LlmEmailClassification {
  kind: EmailKind;
  company: string | null;
  jobTitle: string | null;
}

export type EmailClassifier = (
  email: InboundEmail,
) => Promise<LlmStepResult<LlmEmailClassification>>;

export interface InboxDeps {
  store: Store;
  now: () => Date;
  log?: StageLogger;
  /** The LLM fallback for emails no rule claims; absent means rules only. */
  classify?: EmailClassifier;
  budget?: { limitUsd: number; plannedCallUsd: number };
  /** Tells you an interview request arrived (the alert topic). Failures are logged, not thrown. */
  alert?: (event: InboxEvent) => Promise<void>;
}

export type InboxResult =
  { outcome: "duplicate"; id: string } | { outcome: "processed"; event: InboxEvent };

function excerptOf(text: string): string {
  const collapsed = text
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return collapsed.length > EMAIL_EXCERPT_MAX
    ? `${collapsed.slice(0, EMAIL_EXCERPT_MAX - 1)}…`
    : collapsed;
}

/**
 * What an email of `kind` does to `app` (docs/email.md#what-we-need-from-email). Only a
 * rules-classified email with a strong match changes a status by itself (the caller passes
 * anything else as `llm`, which only suggests), and only `submitted → rejected`,
 * `submitted → interviewing` and `interviewing → rejected`. Nothing here moves an application out
 * of `submitting` or towards another attempt (invariant 2, D-029): a confirmation after an unclear
 * attempt only suggests `submitted`, which you apply.
 */
export function decideAction(
  kind: EmailKind,
  classifiedBy: ClassifiedBy,
  app: Application | null,
  latestAttempt: SubmissionAttempt | null,
): InboxAction {
  if (kind === "other") return { type: "none", why: "not about an application's status" };
  if (kind === "verification_code") return { type: "none", why: "a code is relayed, not acted on" };
  if (app === null) return { type: "none", why: "no application matched" };
  const auto = classifiedBy === "rules";
  const change = (to: Application["status"], why: string): InboxAction =>
    auto ? { type: "status_changed", from: app.status, to } : { type: "suggested", to, why };

  if (app.status === "submitting") {
    return { type: "none", why: "the runner is still working on it; its result decides" };
  }
  if (app.status === "needs_attention") {
    const unclear = latestAttempt !== null && attemptMayHaveSubmitted(latestAttempt);
    return {
      type: "suggested",
      to: "submitted",
      why: unclear
        ? "this email suggests the form was sent during the unclear runner attempt"
        : "this email suggests the application reached the employer",
    };
  }
  switch (kind) {
    case "confirmation":
      return { type: "none", why: `already ${app.status}` };
    case "rejection":
      if (app.status === "submitted" || app.status === "interviewing") {
        return change("rejected", "the email reads as a rejection");
      }
      return { type: "none", why: `status is ${app.status}` };
    case "interview_request":
      if (app.status === "submitted") return change("interviewing", "the email asks to talk");
      return { type: "none", why: `status is ${app.status}` };
  }
}

async function classifyWithLlm(
  deps: InboxDeps,
  email: InboundEmail,
  log: StageLogger,
): Promise<{ result: LlmStepResult<LlmEmailClassification> | null; why: string | null }> {
  if (deps.classify === undefined || deps.budget === undefined) {
    return { result: null, why: "no LLM fallback" };
  }
  const flags = await deps.store.flags.get();
  if (!flags.pipelineEnabled) return { result: null, why: "pipeline paused" };
  const day = isoDay(deps.now());
  const spent = await deps.store.counters.llmSpend(day);
  if (
    checkBudget(spent.costUsd, deps.budget.plannedCallUsd, deps.budget.limitUsd).status ===
    "exceeded"
  ) {
    log.warn("daily LLM budget exhausted: email left unclassified", { messageId: email.messageId });
    return { result: null, why: "daily LLM budget exhausted" };
  }
  try {
    const result = await deps.classify(email);
    await deps.store.counters.addLlmSpend(day, result.usage.costUsd, result.attempts);
    return { result, why: null };
  } catch (error) {
    // A failed fallback leaves the email `other` and visible, rather than retrying the Lambda.
    log.warn("email classification failed", {
      messageId: email.messageId,
      kind: error instanceof Error ? error.name : "unknown",
    });
    return { result: null, why: "classification failed" };
  }
}

/**
 * The inbox stage for one email (docs/email.md#processing-option-a): classify (rules first, then
 * the LLM fallback when the email is plausibly about an application), match, act, record.
 * Idempotent: a redelivered message id is a no-op, and a status change is a conditional write
 * that a retry cannot repeat.
 */
export async function processInboundEmail(
  deps: InboxDeps,
  email: InboundEmail,
): Promise<InboxResult> {
  const log = deps.log ?? silentLogger;
  const { store } = deps;
  if ((await store.inbox.get(email.messageId)) !== null) {
    log.info("email already processed", { messageId: email.messageId });
    return { outcome: "duplicate", id: email.messageId };
  }

  const ats = atsForSender(email.fromAddress);
  const rules = classifyByRules(email);
  let hints: EmailHints = extractHints(email);
  let match: EmailMatch = await matchEmail(store, email, hints, deps.now());

  let kind: EmailKind = rules?.kind ?? "other";
  let classifiedBy: ClassifiedBy = rules === null ? "none" : "rules";
  let llm: InboxEvent["llm"] = null;
  // Only mail that is plausibly about an application costs a model call.
  const relevant = ats !== null || match.application !== null || match.candidates.length > 0;
  if (rules === null && relevant) {
    const { result } = await classifyWithLlm(deps, email, log);
    if (result !== null) {
      const { output, ...meta } = result;
      llm = meta;
      // A model never yields a code: without the pattern there is nothing to relay.
      kind = output.kind === "verification_code" ? "other" : output.kind;
      classifiedBy = "llm";
      if (match.application === null && (output.company !== null || output.jobTitle !== null)) {
        hints = {
          companyHint: hints.companyHint ?? output.company,
          titleHint: hints.titleHint ?? output.jobTitle,
        };
        match = await matchEmail(store, email, hints, deps.now());
      }
    }
  }

  const app = match.application;
  const attempts = app === null ? [] : await store.attempts.list(app.jobId);
  // Only a strong match (a job link, or the company and title) may change a status by itself;
  // a company-only match (one application at that company) suggests (D-032).
  const strong = match.matchedBy === "job_link" || match.matchedBy === "company_title";
  let action = decideAction(kind, strong ? classifiedBy : "llm", app, attempts.at(-1) ?? null);
  const receivedAt = email.receivedAt;

  if (kind === "verification_code") {
    const code = rules?.code ?? null;
    if (code === null) {
      action = { type: "none", why: "no code found in the email" };
    } else {
      await store.codes.put({
        messageId: email.messageId,
        receivedAt,
        code,
        ats,
        companyHint: hints.companyHint,
        jobId: app?.jobId ?? null,
      });
      action = { type: "code_stored" };
    }
  }

  if (action.type === "status_changed" && app !== null) {
    const next = transition(app, action.to, {
      at: deps.now().toISOString(),
      actor: "email",
      reason: `email ${email.messageId} (${rules?.rule ?? kind})`,
    });
    if (!(await store.applications.save(next, app.status))) {
      action = { type: "none", why: "the application changed while the email was processed" };
    }
  }

  const event: InboxEvent = {
    id: email.messageId,
    receivedAt,
    sentAt: email.sentAt,
    fromAddress: email.fromAddress,
    fromName: email.fromName,
    subject: email.subject.slice(0, 500),
    excerpt: excerptOf(email.text),
    kind,
    classifiedBy,
    rule: rules?.rule ?? null,
    ats,
    companyHint: hints.companyHint,
    titleHint: hints.titleHint,
    jobId: app?.jobId ?? null,
    matchedBy: app === null ? "none" : match.matchedBy,
    candidates: match.candidates,
    action,
    llm,
    dismissedAt: null,
    linkedAt: null,
  };
  if (!(await store.inbox.put(event))) {
    return { outcome: "duplicate", id: email.messageId };
  }
  log.info("email processed", {
    messageId: email.messageId,
    kind,
    classifiedBy,
    rule: event.rule,
    jobId: event.jobId,
    matchedBy: event.matchedBy,
    action: action.type,
    to: action.type === "status_changed" || action.type === "suggested" ? action.to : null,
  });

  if (kind === "interview_request" && app !== null && deps.alert !== undefined) {
    try {
      await deps.alert(event);
    } catch (error) {
      log.warn("interview alert failed", {
        messageId: email.messageId,
        kind: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  return { outcome: "processed", event };
}

/** What the API's link and dismiss endpoints return. */
export type InboxUserResult =
  | { outcome: "ok"; event: InboxEvent }
  | { outcome: "not_found" }
  | { outcome: "no_application" }
  | { outcome: "conflict" };

/**
 * `POST /inbox/:id/link`: attaches an unmatched email to an application. It never changes a
 * status: what the email would have done becomes a suggestion on the timeline, which you apply.
 */
export async function linkEmail(
  deps: Pick<InboxDeps, "store" | "now">,
  id: string,
  jobId: JobId,
): Promise<InboxUserResult> {
  const event = await deps.store.inbox.get(id);
  if (event === null) return { outcome: "not_found" };
  if (event.jobId !== null) return { outcome: "conflict" };
  const app = await deps.store.applications.get(jobId);
  if (app === null) return { outcome: "no_application" };
  const attempts = await deps.store.attempts.list(jobId);
  const decided = decideAction(event.kind, "llm", app, attempts.at(-1) ?? null);
  const placement = event.dismissedAt === null ? "unmatched" : "dismissed";
  const next: InboxEvent = {
    ...event,
    jobId,
    matchedBy: "user",
    linkedAt: deps.now().toISOString(),
    dismissedAt: null,
    // A stored code keeps its action; anything that would change a status is only suggested.
    action: event.action.type === "code_stored" ? event.action : decided,
  };
  if (!(await deps.store.inbox.update(next, placement))) return { outcome: "conflict" };
  return { outcome: "ok", event: next };
}

/** `POST /inbox/:id/dismiss`: out of the unmatched list; still listed under dismissed. */
export async function dismissEmail(
  deps: Pick<InboxDeps, "store" | "now">,
  id: string,
): Promise<InboxUserResult> {
  const event = await deps.store.inbox.get(id);
  if (event === null) return { outcome: "not_found" };
  if (event.jobId !== null || event.dismissedAt !== null) return { outcome: "conflict" };
  const next: InboxEvent = { ...event, dismissedAt: deps.now().toISOString() };
  if (!(await deps.store.inbox.update(next, "unmatched"))) return { outcome: "conflict" };
  return { outcome: "ok", event: next };
}
