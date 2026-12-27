import type { FitScore, Job, JobRecord } from "@job-agent/core";
import { useId, useState } from "react";
import { SafeHtml } from "./SafeHtml.tsx";
import { atsLabel, formatDate, jobFacts } from "./format.ts";
import { CheckIcon, ExternalLinkIcon, MinusIcon } from "./icons.tsx";
import { summarizePosting } from "./job-summary.ts";
import { EmptyLine, Section } from "./ui.tsx";

/** The lines under a job's title on its detail pages. */
export function JobMeta({ job }: { job: JobRecord }) {
  return (
    <>
      <p className="text-base text-ink-soft">{jobFacts(job).join(" · ")}</p>
      <p>
        {job.postedAt === null
          ? `First seen ${formatDate(job.firstSeenAt)}`
          : `Posted ${formatDate(job.postedAt)}`}{" "}
        on {atsLabel(job)}
      </p>
    </>
  );
}

/** Opens the posting on the employer's site, as a button: it is the most used way out of the app. */
export function PostingLink({ job, primary = false }: { job: JobRecord; primary?: boolean }) {
  return (
    <a
      href={job.postingUrl}
      target="_blank"
      rel="noopener noreferrer"
      className={`btn ${primary ? "btn-primary" : ""}`}
    >
      View posting
      <ExternalLinkIcon />
    </a>
  );
}

function FitList({
  title,
  items,
  kind,
  empty,
}: {
  title: string;
  items: string[];
  kind: "strength" | "gap";
  empty: string;
}) {
  const Icon = kind === "strength" ? CheckIcon : MinusIcon;
  return (
    <div className="rounded-lg border border-line p-3 sm:p-4">
      <h3 className="mb-2 text-sm font-semibold text-ink">{title}</h3>
      {items.length === 0 ? (
        <p className="text-sm text-ink-muted">{empty}</p>
      ) : (
        <ul className="space-y-2 text-sm text-ink-soft">
          {items.map((item) => (
            <li key={item} className="flex gap-2">
              <Icon
                className={`mt-0.5 shrink-0 ${kind === "strength" ? "text-success" : "text-warning"}`}
              />
              <span className="min-w-0">{item}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The same bands as `ScoreBadge`. */
function matchFor(score: number): { label: string; color: string } {
  if (score >= 80) return { label: "Strong match", color: "text-success" };
  if (score >= 55) return { label: "Good match", color: "text-accent-ink" };
  return { label: "Weak match", color: "text-ink-soft" };
}

/** The score, why, and strengths beside gaps (one column on phones). */
export function FitDetails({ fit }: { fit: FitScore | null }) {
  if (fit === null) return <EmptyLine>This job hasn&apos;t been scored.</EmptyLine>;
  const match = matchFor(fit.score);
  return (
    <div className="space-y-5">
      <div>
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className={`text-4xl font-semibold tracking-tight tabular-nums ${match.color}`}>
            {fit.score}
          </span>
          <span className="text-sm text-ink-muted">out of 100</span>
          <span className={`text-sm font-medium ${match.color}`}>· {match.label}</span>
        </p>
        <p className="mt-2 leading-relaxed text-ink-soft">{fit.summary}</p>
      </div>
      {fit.dealBreakers.length > 0 && (
        <div className="rounded-lg border border-danger-line bg-danger-soft p-3 text-sm text-danger">
          <h3 className="mb-1 font-semibold">Deal-breakers</h3>
          <ul className="list-disc space-y-1 pl-5">
            {fit.dealBreakers.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <FitList title="Strengths" items={fit.strengths} kind="strength" empty="None listed." />
        <FitList title="Gaps" items={fit.gaps} kind="gap" empty="None found." />
      </div>
    </div>
  );
}

/** A few lines about the job, with the full posting behind a toggle. */
export function JobDescription({ posting }: { posting: Job | null }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const summary = posting === null ? null : summarizePosting(posting.descriptionText);
  if (posting === null) {
    return (
      <Section title="Job description">
        <EmptyLine>The description is no longer stored. Try the posting itself.</EmptyLine>
      </Section>
    );
  }
  return (
    <Section title="Job description">
      <div id={id}>
        {expanded ? (
          <SafeHtml html={posting.descriptionHtml} className="prose-job text-sm" />
        ) : (
          <p className="text-sm leading-relaxed text-ink-soft">
            {summary ?? "This posting has no description."}
          </p>
        )}
      </div>
      <button
        type="button"
        className="btn mt-4"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => {
          setExpanded((open) => !open);
        }}
      >
        {expanded ? "Show less" : "Show full description"}
      </button>
    </Section>
  );
}
