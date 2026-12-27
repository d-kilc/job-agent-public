import { ApplicationStatus, type StatusChange } from "@job-agent/core";
import type { ReactNode } from "react";
import { ApiRequestError } from "../api/client.ts";
import { STATUS_LABEL, formatDateTime } from "./format.ts";
import { InboxIcon } from "./icons.tsx";

export type Tone = "neutral" | "accent" | "info" | "success" | "warning" | "danger";

/**
 * The one badge in the app: same height, shape and type everywhere, in sentence case. Tones mean
 * the same thing on every page: accent = ready for you, warning = waiting on you, danger = failed
 * or ended badly, info = in progress or AI-written, success = went well, neutral = everything else.
 */
export function Badge({
  tone,
  children,
  title,
}: {
  tone: Tone;
  children: ReactNode;
  title?: string;
}) {
  return (
    <span title={title} className={`tone-${tone} badge`}>
      {children}
    </span>
  );
}

const STATUS_TONE: Record<ApplicationStatus, Tone> = {
  discovered: "neutral",
  filtered_out: "neutral",
  scored: "info",
  below_threshold: "neutral",
  tailoring: "info",
  ready_for_review: "accent",
  approved: "success",
  submitting: "info",
  submitted: "success",
  needs_attention: "warning",
  skipped: "neutral",
  closed: "neutral",
  rejected: "danger",
  interviewing: "success",
  offer: "success",
  withdrawn: "neutral",
};

export function StatusBadge({ status }: { status: ApplicationStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;
}

/** The fit score as a badge: strong fits stand out, weak ones recede. */
export function ScoreBadge({ score, title }: { score: number | null | undefined; title?: string }) {
  if (score === null || score === undefined) {
    return <span className="text-ink-faint">–</span>;
  }
  const tone: Tone = score >= 80 ? "success" : score >= 55 ? "accent" : "neutral";
  return (
    <span title={title} className={`tone-${tone} badge min-w-10 justify-center font-semibold`}>
      {score}
    </span>
  );
}

export function StatusSelect({
  value,
  onChange,
  id,
  counts,
}: {
  value: ApplicationStatus;
  onChange: (status: ApplicationStatus) => void;
  id: string;
  /** Shown beside the statuses that have one. */
  counts?: Partial<Record<ApplicationStatus, number>>;
}) {
  return (
    <select
      id={id}
      className="field w-full"
      value={value}
      onChange={(event) => {
        onChange(ApplicationStatus.parse(event.target.value));
      }}
    >
      {ApplicationStatus.options.map((status) => (
        <option key={status} value={status}>
          {STATUS_LABEL[status]}
          {counts?.[status] === undefined ? "" : ` (${String(counts[status])})`}
        </option>
      ))}
    </select>
  );
}

export function ErrorMessage({ error, prefix }: { error: unknown; prefix?: string }) {
  const message =
    error instanceof ApiRequestError
      ? error.status === 409
        ? `${error.message} Reload to see the current state.`
        : error.message
      : error instanceof Error
        ? error.message
        : "Something went wrong";
  return (
    <p
      role="alert"
      className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-sm text-danger"
    >
      {prefix !== undefined ? `${prefix}: ` : ""}
      {message}
    </p>
  );
}

export function PageHeader({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">{title}</h1>
        {description !== undefined && (
          <div className="mt-1 text-sm text-ink-muted">{description}</div>
        )}
      </div>
      {children}
    </div>
  );
}

export function Section({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-ink">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** The top of a detail page: breadcrumbs, the title, meta lines and badges on the right. */
export function DetailHeader({
  crumbs,
  title,
  meta,
  badges,
  actions,
}: {
  crumbs: ReactNode;
  title: string;
  meta: ReactNode;
  badges?: ReactNode;
  /** Buttons for leaving the app: the posting, the application form. */
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">{crumbs}</div>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          {badges !== undefined && (
            <div className="mb-2 flex flex-wrap items-center gap-2">{badges}</div>
          )}
          <h1 className="text-2xl font-semibold tracking-tight text-balance text-ink">{title}</h1>
          <div className="mt-1.5 space-y-1 text-sm text-ink-muted">{meta}</div>
        </div>
        {actions !== undefined && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 max-sm:*:flex-1">
            {actions}
          </div>
        )}
      </div>
    </div>
  );
}

/** Loading, centred in the page; `inline` centres it in the card or frame it stands in for. */
export function Loading({
  label = "Loading…",
  inline = false,
}: {
  label?: string;
  inline?: boolean;
}) {
  return (
    <div
      aria-live="polite"
      className={`flex flex-col items-center justify-center gap-3 text-sm text-ink-muted ${inline ? "py-10" : "min-h-[50vh]"}`}
    >
      <span
        aria-hidden="true"
        className="size-6 animate-spin rounded-full border-2 border-line-strong border-t-accent motion-reduce:animate-none"
      />
      {label}
    </div>
  );
}

/** An empty page or list, centred in the space the content would take. */
export function EmptyNote({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center px-6 text-center">
      <span className="mb-4 flex size-12 items-center justify-center rounded-full bg-surface-muted text-ink-muted">
        <InboxIcon width={22} height={22} />
      </span>
      <p className="font-medium text-ink">{title}</p>
      {children !== undefined && (
        <div className="mx-auto mt-1 max-w-sm text-sm text-balance text-ink-muted">{children}</div>
      )}
      {action !== undefined && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** Nothing to show inside a card: one centred line. */
export function EmptyLine({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-balance text-ink-muted">{children}</p>;
}

export function ReasonList({ reasons }: { reasons: string[] }) {
  if (reasons.length === 0) return null;
  return (
    <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-muted">
      {reasons.map((reason) => (
        <li key={reason}>{reason}</li>
      ))}
    </ul>
  );
}

export function Timeline({ history }: { history: StatusChange[] }) {
  if (history.length === 0) return <EmptyLine>No changes yet.</EmptyLine>;
  return (
    <ol className="relative space-y-3 border-l border-line pl-4">
      {[...history].reverse().map((change, index) => (
        <li key={`${change.at}-${String(index)}`} className="relative text-sm">
          <span
            aria-hidden="true"
            className="absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-line-strong ring-4 ring-surface"
          />
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <StatusBadge status={change.from} />
            <span aria-hidden="true" className="text-ink-faint">
              →
            </span>
            <StatusBadge status={change.to} />
            <span className="text-ink-muted">by {change.actor.replace("_", " ")}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-ink-muted">
            <time dateTime={change.at}>{formatDateTime(change.at)}</time>
            {change.reason !== undefined && (
              // Codes like `fidelity_failed` read as words; free text is shown as written.
              <span className="text-ink-soft">
                {/^[a-z_]+$/.test(change.reason) ? change.reason.replace(/_/g, " ") : change.reason}
              </span>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
