import {
  ManualStatus,
  allowedTransitions,
  type ApplicationDetail,
  type ApplicationStatus,
  type InboxEvent,
  type SubmissionAttempt,
} from "@job-agent/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { useApi } from "../api/context.ts";
import { DownloadIcon } from "../components/icons.tsx";
import { FitDetails, JobDescription, JobMeta, PostingLink } from "../components/job.tsx";
import {
  Badge,
  DetailHeader,
  EmptyLine,
  ErrorMessage,
  Loading,
  ReasonList,
  Section,
  StatusBadge,
  Timeline,
  type Tone,
} from "../components/ui.tsx";
import { STATUS_LABEL, formatDateTime } from "../components/format.ts";
import { ArtifactLink } from "./artifacts.tsx";
import { attentionFor } from "./attention.ts";
import { useRunnerActive } from "./runner-status.ts";
import { EmailCard } from "./email-parts.tsx";

export function ApplicationDetailPage() {
  const { jobId = "" } = useParams();
  const api = useApi();
  const detail = useQuery({
    queryKey: ["application", jobId],
    queryFn: () => api.getApplication(jobId),
  });

  if (detail.isPending) return <Loading />;
  if (detail.isError) {
    return <ErrorMessage error={detail.error} prefix="Could not load the application" />;
  }
  return <Detail detail={detail.data} />;
}

function Detail({ detail }: { detail: ApplicationDetail }) {
  const { job, posting, application, evaluation, attempts, emails } = detail;
  const runnerActive = useRunnerActive();
  const attention = attentionFor(detail);
  const reviewable = application.status === "ready_for_review" || attention !== null;
  const resume = detail.revisions.at(-1)?.files.resumePdf ?? null;
  const letter = detail.revisions.at(-1)?.files.coverLetterPdf ?? null;

  return (
    <>
      <DetailHeader
        crumbs={
          <Link to="/applications" className="link">
            ← Applications
          </Link>
        }
        title={job.title}
        meta={<JobMeta job={job} />}
        badges={<StatusBadge status={application.status} />}
        actions={
          <PostingLink job={job} primary={!reviewable && application.status !== "approved"} />
        }
      />

      {application.status === "approved" && (
        <div className="card mb-4 flex flex-col gap-3 border-warning-line p-4 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div>
            <p className="font-semibold text-ink">Approved, not sent yet</p>
            <p className="mt-0.5 text-ink-soft">
              {runnerActive === true
                ? "The runner will send it."
                : "To send it yourself, apply by hand, then mark it as submitted."}
            </p>
          </div>
          <Link
            to={`/review/${encodeURIComponent(job.id)}?apply`}
            className="btn btn-primary shrink-0"
          >
            Apply by hand
          </Link>
        </div>
      )}
      {reviewable && (
        <div
          className={`card mb-4 flex flex-col gap-3 p-4 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-5 ${attention === null ? "" : "border-warning-line"}`}
        >
          <div>
            <p className="font-semibold text-ink">
              {attention === null ? "Ready for your review" : attention.title}
            </p>
            <p className="mt-0.5 text-ink-soft">
              {attention === null
                ? "The resume, cover letter and answers are written."
                : attention.explanation}
            </p>
          </div>
          <Link to={`/review/${encodeURIComponent(job.id)}`} className="btn btn-primary shrink-0">
            {attention === null ? "Review application" : "Review and fix"}
          </Link>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:items-start">
        <div className="space-y-4">
          <Section title="Fit">
            <FitDetails fit={application.fit} />
            {evaluation?.policy !== null && evaluation?.policy !== undefined && (
              <p className="mt-3 text-sm text-ink-muted">
                Scored {evaluation.policy.effectiveScore}
                {evaluation.policy.capped ? " after deal-breakers" : ""}; applications are written
                from {evaluation.policy.threshold}.
              </p>
            )}
            {application.filterReasons.length > 0 && (
              <div className="mt-3">
                <h3 className="mb-1 text-sm font-medium text-ink">Why it was filtered out</h3>
                <ReasonList reasons={application.filterReasons} />
              </div>
            )}
            {evaluation?.error !== null && evaluation?.error !== undefined && (
              <p className="mt-3 text-sm text-danger">
                Scoring failed ({evaluation.error.kind}): {evaluation.error.message}
              </p>
            )}
          </Section>
          <JobDescription posting={posting} />
          {attempts.length > 0 && (
            <Section title="Runner attempts">
              <Attempts attempts={attempts} />
            </Section>
          )}
          {emails.length > 0 && (
            <Section title="Emails">
              <Emails emails={emails} application={application} />
            </Section>
          )}
        </div>
        <div className="space-y-4">
          <Actions application={application} />
          {(resume !== null || letter !== null) && (
            <Section title="Documents">
              <div className="flex flex-wrap gap-2">
                {resume !== null && (
                  <ArtifactLink objectKey={resume} disposition="attachment" className="btn">
                    <DownloadIcon /> Download resume
                  </ArtifactLink>
                )}
                {letter !== null && (
                  <ArtifactLink objectKey={letter} disposition="attachment" className="btn">
                    <DownloadIcon /> Download cover letter
                  </ArtifactLink>
                )}
              </div>
            </Section>
          )}
          <Section title="Timeline">
            <Timeline history={application.history} />
          </Section>
        </div>
      </div>
    </>
  );
}

/**
 * The application's emails, newest first (docs/email.md). A suggested status change gets a button
 * that records it through the manual-status endpoint, as you; nothing here applies it by itself.
 */
function Emails({
  emails,
  application,
}: {
  emails: InboxEvent[];
  application: ApplicationDetail["application"];
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const apply = useMutation({
    mutationFn: ({ to, id }: { to: ManualStatus; id: string }) =>
      api.setStatus(application.jobId, { to, reason: `from email ${id}` }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["application", application.jobId] }),
        queryClient.invalidateQueries({ queryKey: ["applications"] }),
      ]),
  });
  const allowed = allowedTransitions(application.status);
  return (
    <ol className="space-y-5">
      {[...emails].reverse().map((email) => {
        const action = email.action;
        const suggested =
          action.type === "suggested" &&
          ManualStatus.safeParse(action.to).success &&
          allowed.includes(action.to)
            ? ManualStatus.parse(action.to)
            : null;
        return (
          <li key={email.id}>
            <EmailCard email={email}>
              {suggested !== null && (
                <button
                  type="button"
                  className="btn"
                  disabled={apply.isPending}
                  onClick={() => {
                    apply.mutate({ to: suggested, id: email.id });
                  }}
                >
                  Apply: mark {STATUS_LABEL[suggested].toLowerCase()}
                </button>
              )}
            </EmailCard>
          </li>
        );
      })}
      {apply.isError && <ErrorMessage error={apply.error} prefix="Status change failed" />}
    </ol>
  );
}

const ATTEMPT_OUTCOME: Record<NonNullable<SubmissionAttempt["outcome"]>, string> = {
  submitted: "Submitted",
  needs_attention: "Needs attention",
  closed: "Posting closed",
};

const ATTEMPT_TONE: Record<NonNullable<SubmissionAttempt["outcome"]>, Tone> = {
  submitted: "success",
  needs_attention: "warning",
  closed: "neutral",
};

/** What the runner did, newest first, with its screenshots (docs/runner.md#evidence). */
function Attempts({ attempts }: { attempts: SubmissionAttempt[] }) {
  return (
    <ol className="space-y-4 text-sm">
      {[...attempts].reverse().map((attempt) => (
        <li key={attempt.startedAt} className="space-y-1">
          <p>
            <time dateTime={attempt.startedAt} className="text-ink-muted">
              {formatDateTime(attempt.startedAt)}
            </time>{" "}
            · version {attempt.revision}{" "}
            <Badge tone={attempt.outcome === null ? "info" : ATTEMPT_TONE[attempt.outcome]}>
              {attempt.outcome === null ? "In progress" : ATTEMPT_OUTCOME[attempt.outcome]}
            </Badge>
            {attempt.reason !== null ? ` (${attempt.reason.replace(/_/g, " ")})` : ""}
            {attempt.finishedAt !== null ? ` · finished ${formatDateTime(attempt.finishedAt)}` : ""}
          </p>
          {attempt.evidence !== null && <p className="text-ink-soft">{attempt.evidence}</p>}
          {attempt.fieldKeys.length > 0 && (
            <p className="text-ink-muted">Fields: {attempt.fieldKeys.join(", ")}</p>
          )}
          <div className="flex flex-wrap gap-3">
            {attempt.artifacts.beforeSubmit !== null && (
              <Screenshot objectKey={attempt.artifacts.beforeSubmit} title="Before submit" />
            )}
            {attempt.artifacts.afterSubmit !== null && (
              <Screenshot objectKey={attempt.artifacts.afterSubmit} title="After submit" />
            )}
            {attempt.artifacts.trace !== null && (
              <ArtifactLink
                objectKey={attempt.artifacts.trace}
                disposition="attachment"
                className="link self-end text-xs"
              >
                Download Playwright trace
              </ArtifactLink>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

function useArtifactUrl(objectKey: string) {
  const api = useApi();
  return useQuery({
    queryKey: ["artifact", objectKey],
    queryFn: () => api.artifactUrl(objectKey),
    staleTime: 4 * 60 * 1000,
  });
}

function Screenshot({ objectKey, title }: { objectKey: string; title: string }) {
  const url = useArtifactUrl(objectKey);
  if (url.isPending) return <span className="text-ink-muted">{title}…</span>;
  if (url.isError) return <ErrorMessage error={url.error} prefix={`Could not load ${title}`} />;
  return (
    <a href={url.data.url} target="_blank" rel="noopener noreferrer" className="block">
      <img
        src={url.data.url}
        alt={`${title} screenshot`}
        loading="lazy"
        className="h-40 w-auto rounded-lg border border-line bg-surface-muted object-cover object-top"
      />
      <span className="link text-xs">{title}</span>
    </a>
  );
}

function Actions({ application }: { application: ApplicationDetail["application"] }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [confirmSkip, setConfirmSkip] = useState(false);
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["application", application.jobId] }),
      queryClient.invalidateQueries({ queryKey: ["applications"] }),
      queryClient.invalidateQueries({ queryKey: ["jobs"] }),
    ]);
  const body = () => (reason.trim() === "" ? {} : { reason: reason.trim() });
  const skip = useMutation({
    mutationFn: () => api.skipApplication(application.jobId, body()),
    onSuccess: refresh,
  });
  const setStatus = useMutation({
    mutationFn: (to: ManualStatus) => api.setStatus(application.jobId, { to, ...body() }),
    onSuccess: refresh,
  });

  const allowed = allowedTransitions(application.status);
  const canSkip = allowed.includes("skipped");
  const manual = ManualStatus.options.filter((to: ApplicationStatus) => allowed.includes(to));
  if (!canSkip && manual.length === 0) {
    return (
      <Section title="Actions">
        <EmptyLine>
          Nothing to do by hand from {STATUS_LABEL[application.status].toLowerCase()}.
        </EmptyLine>
      </Section>
    );
  }
  const busy = skip.isPending || setStatus.isPending;
  return (
    <Section title="Actions">
      <label className="block text-sm">
        <span className="label">Reason (optional)</span>
        <input
          className="field w-full"
          value={reason}
          maxLength={500}
          onChange={(event) => {
            setReason(event.target.value);
          }}
        />
      </label>
      <div className="mt-3 flex flex-wrap gap-2">
        {canSkip && (
          <button
            type="button"
            className={confirmSkip ? "btn btn-danger" : "btn"}
            disabled={busy}
            onClick={() => {
              if (confirmSkip) skip.mutate();
              else setConfirmSkip(true);
            }}
          >
            {confirmSkip ? "Skip for good" : "Skip"}
          </button>
        )}
        {manual.map((to) => (
          <button
            key={to}
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              setStatus.mutate(to);
            }}
          >
            Mark {STATUS_LABEL[to].toLowerCase()}
          </button>
        ))}
      </div>
      {confirmSkip && (
        <p className="mt-2 text-sm text-ink-muted">
          You can&apos;t undo this. The company stays in your list.
        </p>
      )}
      {skip.isError && (
        <div className="mt-3">
          <ErrorMessage error={skip.error} prefix="Skip failed" />
        </div>
      )}
      {setStatus.isError && (
        <div className="mt-3">
          <ErrorMessage error={setStatus.error} prefix="Status change failed" />
        </div>
      )}
    </Section>
  );
}
