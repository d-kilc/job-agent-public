import type { EmailKind, InboxAction, InboxEvent } from "@job-agent/core";
import { formatDateTime, STATUS_LABEL } from "../components/format.ts";
import { Badge, type Tone } from "../components/ui.tsx";

const EMAIL_KIND_LABEL: Record<EmailKind, string> = {
  confirmation: "Confirmation",
  verification_code: "Security code",
  rejection: "Rejection",
  interview_request: "Interview request",
  other: "Other",
};

const KIND_TONE: Record<EmailKind, Tone> = {
  confirmation: "neutral",
  verification_code: "neutral",
  rejection: "danger",
  interview_request: "success",
  other: "neutral",
};

function describeAction(action: InboxAction): string {
  switch (action.type) {
    case "status_changed":
      return `Moved ${STATUS_LABEL[action.from].toLowerCase()} → ${STATUS_LABEL[action.to].toLowerCase()}`;
    case "suggested":
      return `Suggests ${STATUS_LABEL[action.to].toLowerCase()}: ${action.why}`;
    case "code_stored":
      return "Code relayed to the runner (kept 15 minutes)";
    case "none":
      return `No change: ${action.why}`;
  }
}

function senderDomain(address: string): string {
  return address.split("@").pop() ?? address;
}

/**
 * One email, as text only: the excerpt is rendered in a text node inside <pre>, never as HTML
 * (docs/email.md#security). The sender shows its name and domain, not the full address.
 */
export function EmailCard({ email, children }: { email: InboxEvent; children?: React.ReactNode }) {
  return (
    <article className="space-y-2 text-sm" aria-label={`Email: ${email.subject}`}>
      <p className="flex flex-wrap items-center gap-2">
        <Badge tone={KIND_TONE[email.kind]}>{EMAIL_KIND_LABEL[email.kind]}</Badge>
        <time dateTime={email.receivedAt} className="text-ink-muted">
          {formatDateTime(email.receivedAt)}
        </time>
        <span className="text-ink-muted">
          · {email.fromName ?? "unknown sender"} ({senderDomain(email.fromAddress)})
        </span>
        <span className="text-ink-faint">
          ·{" "}
          {email.classifiedBy === "llm"
            ? "classified by the model"
            : email.classifiedBy === "rules"
              ? "rule"
              : "unclassified"}
        </span>
      </p>
      <p className="font-medium text-ink">{email.subject || "(no subject)"}</p>
      <pre className="max-h-48 overflow-auto rounded-lg border border-line bg-surface-muted p-3 font-sans whitespace-pre-wrap text-ink-soft">
        {email.excerpt}
      </pre>
      <p className="text-ink-muted">{describeAction(email.action)}</p>
      {children}
    </article>
  );
}
