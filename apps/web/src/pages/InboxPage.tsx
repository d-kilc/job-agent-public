import type { ApplicationListItem, ApplicationStatus, InboxEvent } from "@job-agent/core";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useSearchParams } from "react-router";
import { useApi } from "../api/context.ts";
import { STATUS_LABEL } from "../components/format.ts";
import { EmptyNote, ErrorMessage, Loading, PageHeader, Section } from "../components/ui.tsx";
import { EmailCard } from "./email-parts.tsx";

/** Applications an email can be linked to: the ones that were sent or are being sent. */
const LINKABLE: readonly ApplicationStatus[] = [
  "submitted",
  "interviewing",
  "needs_attention",
  "submitting",
  "rejected",
  "offer",
];

/**
 * Emails no application claimed (docs/email.md): link each to the application it is about, or
 * dismiss it. Linking never changes a status; what the email would have done shows as a
 * suggestion on the application's page.
 */
export function InboxPage() {
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const state = params.get("state") === "dismissed" ? "dismissed" : "unmatched";
  const inbox = useQuery({ queryKey: ["inbox", state], queryFn: () => api.listInbox(state) });
  const lists = useQueries({
    queries: LINKABLE.map((status) => ({
      queryKey: ["applications", status],
      queryFn: () => api.listApplications({ status, limit: 100 }),
    })),
  });
  const applications = lists.flatMap((q) => q.data?.items ?? []);
  return (
    <>
      <PageHeader title="Inbox" description="Forwarded job mail that no application claimed.">
        <label className="text-sm sm:w-48">
          <span className="label">Show</span>
          <select
            className="field w-full"
            value={state}
            onChange={(event) => {
              setParams(event.target.value === "dismissed" ? { state: "dismissed" } : {});
            }}
          >
            <option value="unmatched">Unmatched</option>
            <option value="dismissed">Dismissed</option>
          </select>
        </label>
      </PageHeader>
      {inbox.isPending && <Loading />}
      {inbox.isError && <ErrorMessage error={inbox.error} prefix="Could not load the inbox" />}
      {inbox.isSuccess && inbox.data.items.length === 0 && (
        <EmptyNote title={state === "unmatched" ? "No unmatched emails" : "Nothing dismissed"}>
          {state === "unmatched"
            ? "Forwarded job mail that no application claims appears here."
            : undefined}
        </EmptyNote>
      )}
      <div className="space-y-4">
        {inbox.data?.items.map((email) => (
          <Section key={email.id} title={email.companyHint ?? "Unknown company"}>
            <EmailCard email={email}>
              <LinkForm email={email} applications={applications} />
            </EmailCard>
          </Section>
        ))}
      </div>
    </>
  );
}

function label(item: ApplicationListItem): string {
  const job = item.job;
  const name = job === null ? item.application.jobId : `${job.companyName} – ${job.title}`;
  return `${name} (${STATUS_LABEL[item.application.status].toLowerCase()})`;
}

function LinkForm({
  email,
  applications,
}: {
  email: InboxEvent;
  applications: ApplicationListItem[];
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const id = useId();
  // Candidates (equally good matches) first, then the rest.
  const sorted = [...applications].sort(
    (a, b) =>
      Number(email.candidates.includes(b.application.jobId)) -
        Number(email.candidates.includes(a.application.jobId)) || label(a).localeCompare(label(b)),
  );
  const [jobId, setJobId] = useState(email.candidates[0] ?? "");
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["inbox"] }),
      queryClient.invalidateQueries({ queryKey: ["application"] }),
    ]);
  const link = useMutation({
    mutationFn: () => api.linkEmail(email.id, { jobId }),
    onSuccess: refresh,
  });
  const dismiss = useMutation({ mutationFn: () => api.dismissEmail(email.id), onSuccess: refresh });
  const busy = link.isPending || dismiss.isPending;
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-3 sm:flex-row sm:flex-wrap sm:items-end">
      <label htmlFor={id} className="block min-w-0 sm:w-full sm:max-w-md">
        <span className="label">Link to application</span>
        <select
          id={id}
          className="field w-full"
          value={jobId}
          onChange={(event) => {
            setJobId(event.target.value);
          }}
        >
          <option value="">Choose…</option>
          {sorted.map((item) => (
            <option key={item.application.jobId} value={item.application.jobId}>
              {email.candidates.includes(item.application.jobId) ? "★ " : ""}
              {label(item)}
            </option>
          ))}
        </select>
      </label>
      <div className="flex gap-2">
        <button
          type="button"
          className="btn btn-primary flex-1 sm:flex-none"
          disabled={busy || jobId === ""}
          onClick={() => {
            link.mutate();
          }}
        >
          Link
        </button>
        {email.dismissedAt === null && (
          <button
            type="button"
            className="btn flex-1 sm:flex-none"
            disabled={busy}
            onClick={() => {
              dismiss.mutate();
            }}
          >
            Dismiss
          </button>
        )}
      </div>
      {link.isError && <ErrorMessage error={link.error} prefix="Link failed" />}
      {dismiss.isError && <ErrorMessage error={dismiss.error} prefix="Dismiss failed" />}
    </div>
  );
}
