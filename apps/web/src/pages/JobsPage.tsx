import {
  ApplicationStatus,
  PROMOTABLE_STATUSES,
  type JobListItem,
  type JobsQuery,
} from "@job-agent/core";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useApi } from "../api/context.ts";
import {
  EmptyNote,
  ErrorMessage,
  Loading,
  PageHeader,
  ReasonList,
  ScoreBadge,
  StatusBadge,
  StatusSelect,
} from "../components/ui.tsx";
import { jobFacts } from "../components/format.ts";
import { PostingLink } from "../components/job.tsx";

const DEFAULT_STATUS: ApplicationStatus = "below_threshold";

function queryFromParams(params: URLSearchParams): JobsQuery {
  const company = params.get("company")?.trim();
  const status = ApplicationStatus.safeParse(params.get("status"));
  const query: JobsQuery = { limit: 50 };
  if (company !== undefined && company !== "") query.company = company;
  if (status.success) query.status = status.data;
  else if (query.company === undefined) query.status = DEFAULT_STATUS;
  return query;
}

export function JobsPage() {
  const [params, setParams] = useSearchParams();
  const query = queryFromParams(params);
  const [companyDraft, setCompanyDraft] = useState(query.company ?? "");
  const api = useApi();

  const jobs = useInfiniteQuery({
    queryKey: ["jobs", query.status ?? null, query.company ?? null],
    queryFn: ({ pageParam }) =>
      api.listJobs(pageParam === null ? query : { ...query, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const items = jobs.data?.pages.flatMap((page) => page.items) ?? [];

  const update = (next: { status?: ApplicationStatus | null; company?: string }) => {
    const draft = new URLSearchParams(params);
    if (next.status !== undefined) {
      if (next.status === null) draft.delete("status");
      else draft.set("status", next.status);
    }
    if (next.company !== undefined) {
      if (next.company === "") draft.delete("company");
      else draft.set("company", next.company);
    }
    setParams(draft);
  };

  return (
    <>
      <PageHeader title="Jobs" description="Every posting found so far, by status.">
        <form
          className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 sm:flex sm:gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            update({ company: companyDraft.trim() });
          }}
        >
          <label className="min-w-0 text-sm sm:w-48">
            <span className="label">Status</span>
            <StatusSelect
              id="jobs-status"
              value={query.status ?? DEFAULT_STATUS}
              onChange={(status) => {
                update({ status });
              }}
            />
          </label>
          <label className="min-w-0 text-sm sm:w-44">
            <span className="label">Company</span>
            <input
              className="field w-full"
              value={companyDraft}
              placeholder="any"
              onChange={(event) => {
                setCompanyDraft(event.target.value);
              }}
            />
          </label>
          <button type="submit" className="btn">
            Filter
          </button>
        </form>
      </PageHeader>

      {jobs.isPending && <Loading />}
      {jobs.isError && <ErrorMessage error={jobs.error} prefix="Could not load jobs" />}
      {jobs.isSuccess && items.length === 0 && <EmptyNote title="No jobs match this filter" />}
      <ul className="space-y-3">
        {items.map((item) => (
          <JobRow key={item.job.id} item={item} />
        ))}
      </ul>
      {jobs.hasNextPage && (
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            className="btn"
            disabled={jobs.isFetchingNextPage}
            onClick={() => void jobs.fetchNextPage()}
          >
            {jobs.isFetchingNextPage ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
    </>
  );
}

function JobRow({ item }: { item: JobListItem }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { job, application } = item;
  const promote = useMutation({
    mutationFn: () => api.promoteJob(job.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["jobs"] }),
  });
  const promoted = promote.data?.application;
  const status = promoted?.status ?? application?.status ?? null;
  const canPromote = status !== null && PROMOTABLE_STATUSES.includes(status);
  const fit = application?.fit ?? null;

  return (
    <li className="card p-4">
      <div className="flex items-start gap-3">
        <ScoreBadge score={fit?.score} title={fit?.summary} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
            <div className="min-w-0">
              <h2 className="font-medium text-ink">
                {application === null ? (
                  job.title
                ) : (
                  <Link
                    to={`/applications/${encodeURIComponent(job.id)}`}
                    className="hover:text-accent-ink hover:underline"
                  >
                    {job.title}
                  </Link>
                )}
              </h2>
              <p className="mt-0.5 text-sm text-ink-muted">{jobFacts(job).join(" · ")}</p>
            </div>
            {status !== null && <StatusBadge status={status} />}
          </div>
          {application !== null && application.filterReasons.length > 0 && (
            <div className="mt-2">
              <ReasonList reasons={application.filterReasons} />
            </div>
          )}
          {fit !== null && (
            <div className="mt-2 text-sm text-ink-soft">
              <p>{fit.summary}</p>
              {fit.dealBreakers.length > 0 && (
                <p className="mt-1 text-danger">Deal-breakers: {fit.dealBreakers.join("; ")}</p>
              )}
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <PostingLink job={job} />
            {canPromote && (
              <button
                type="button"
                className="btn"
                disabled={promote.isPending}
                onClick={() => {
                  promote.mutate();
                }}
              >
                {status === "needs_attention" ? "Write it again" : "Write an application"}
              </button>
            )}
          </div>
          {promote.isError && (
            <div className="mt-2">
              <ErrorMessage error={promote.error} prefix="Could not start the application" />
            </div>
          )}
        </div>
      </div>
    </li>
  );
}
