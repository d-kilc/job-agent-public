import { llmAnswerCount, type ApplicationListItem } from "@job-agent/core";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useApi } from "../api/context.ts";
import { formatDate, jobFacts } from "../components/format.ts";
import {
  Badge,
  EmptyNote,
  ErrorMessage,
  Loading,
  PageHeader,
  ScoreBadge,
} from "../components/ui.tsx";
import { attentionTitle } from "./attention.ts";
import { useRunnerActive } from "./runner-status.ts";
import { QUEUE_KEY, QUEUE_QUERY, sortQueue } from "./review-queue.ts";

export function ReviewQueuePage() {
  const api = useApi();
  const queue = useQuery({ queryKey: QUEUE_KEY, queryFn: () => api.listApplications(QUEUE_QUERY) });
  const attention = useQuery({
    queryKey: ["applications", "attention"],
    queryFn: () => api.listApplications({ status: "needs_attention", limit: 100 }),
  });
  const approvedList = useQuery({
    queryKey: ["applications", "approved-queue"],
    queryFn: () => api.listApplications({ status: "approved", limit: 100 }),
  });
  const runnerActive = useRunnerActive();
  const approved = approvedList.data === undefined ? [] : sortQueue(approvedList.data.items);
  const ready = queue.data === undefined ? [] : sortQueue(queue.data.items);
  const held = attention.data === undefined ? [] : sortQueue(attention.data.items);
  const loading = queue.isPending || attention.isPending || approvedList.isPending;

  return (
    <>
      <PageHeader
        title="Review queue"
        description={
          loading
            ? undefined
            : `${String(ready.length)} ready · ${String(held.length)} on hold · ${String(approved.length)} approved, not sent`
        }
      />
      {loading && <Loading />}
      {queue.isError && <ErrorMessage error={queue.error} prefix="Could not load the queue" />}
      {attention.isError && (
        <ErrorMessage error={attention.error} prefix="Could not load the applications on hold" />
      )}
      {approvedList.isError && (
        <ErrorMessage
          error={approvedList.error}
          prefix="Could not load the approved applications"
        />
      )}
      {queue.isSuccess &&
        attention.isSuccess &&
        approvedList.isSuccess &&
        ready.length + held.length + approved.length === 0 && (
          <EmptyNote
            title="Nothing to review"
            action={
              <Link to="/jobs" className="btn">
                Browse jobs
              </Link>
            }
          >
            New applications land here once they&apos;re written. The daily digest tells you when.
          </EmptyNote>
        )}
      <div className="space-y-8">
        {!loading && ready.length > 0 && (
          <QueueTable title="Ready to review" items={ready} notes={readyNotes} />
        )}
        {!loading && held.length > 0 && (
          <QueueTable title="Needs attention" items={held} notes={heldNotes} />
        )}
        {!loading && approved.length > 0 && (
          <QueueTable
            title="Approved, not sent yet"
            description={
              runnerActive === null
                ? undefined
                : runnerActive
                  ? "The runner will send these."
                  : "Nothing sends these for you yet. Open one to apply by hand and mark it as submitted."
            }
            items={approved}
            notes={() => null}
            search="?apply"
          />
        )}
      </div>
    </>
  );
}

function questionsNote(item: ApplicationListItem): ReactNode {
  const count = item.application.openQuestionIds.length;
  if (count === 0) return null;
  return (
    <Badge tone="warning">
      {count === 1 ? "1 question" : `${String(count)} questions`} for you
    </Badge>
  );
}

function readyNotes(item: ApplicationListItem): ReactNode {
  const { revision } = item;
  const drafted = revision === null ? 0 : llmAnswerCount(revision);
  if (item.application.openQuestionIds.length === 0 && drafted === 0 && revision?.source !== "user")
    return null;
  return (
    <>
      {questionsNote(item)}
      {drafted > 0 && (
        <Badge tone="info">{drafted === 1 ? "1 AI draft" : `${String(drafted)} AI drafts`}</Badge>
      )}
      {revision?.source === "user" && <Badge tone="neutral">Edited</Badge>}
    </>
  );
}

function heldNotes(item: ApplicationListItem): ReactNode {
  return (
    <>
      <Badge tone="warning">{attentionTitle(item.application)}</Badge>
      {questionsNote(item)}
    </>
  );
}

function QueueTable({
  title,
  description,
  items,
  notes,
  search = "",
}: {
  title: string;
  description?: string | undefined;
  items: ApplicationListItem[];
  notes: (item: ApplicationListItem) => ReactNode;
  /** Added to each link. */
  search?: string;
}) {
  return (
    <section aria-label={title}>
      <div className="mb-3">
        <h2 className="text-base font-semibold text-ink">{title}</h2>
        {description !== undefined && <p className="text-sm text-ink-muted">{description}</p>}
      </div>
      <div className="card overflow-hidden">
        <table className="data-table">
          <thead>
            <tr>
              <th className="w-20">Score</th>
              <th>Job</th>
              <th className="hidden w-36 md:table-cell">Since</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const { application, job } = item;
              const badges = notes(item);
              return (
                <tr key={application.jobId}>
                  <td>
                    <ScoreBadge score={application.fit?.score} title={application.fit?.summary} />
                  </td>
                  <td className="min-w-0">
                    <Link
                      to={`/review/${encodeURIComponent(application.jobId)}${search}`}
                      className="font-medium text-ink hover:text-accent-ink hover:underline"
                    >
                      {job?.title ?? application.jobId}
                    </Link>
                    {job !== null && (
                      <span className="mt-0.5 block text-ink-muted">
                        {jobFacts(job, { brief: true }).join(" · ")}
                      </span>
                    )}
                    {badges !== null && (
                      <span className="mt-2 flex flex-wrap gap-1.5">{badges}</span>
                    )}
                  </td>
                  <td className="hidden text-ink-muted md:table-cell">
                    {formatDate(application.updatedAt)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
