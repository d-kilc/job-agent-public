import { ApplicationStatus, COUNTED_STATUSES } from "@job-agent/core";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { useApi } from "../api/context.ts";
import {
  EmptyNote,
  ErrorMessage,
  Loading,
  PageHeader,
  ScoreBadge,
  StatusBadge,
  StatusSelect,
} from "../components/ui.tsx";
import { STATUS_LABEL, formatDate, jobFacts } from "../components/format.ts";

const DEFAULT_STATUS: ApplicationStatus = "ready_for_review";

export function ApplicationsPage() {
  const [params, setParams] = useSearchParams();
  const parsed = ApplicationStatus.safeParse(params.get("status"));
  const status = parsed.success ? parsed.data : DEFAULT_STATUS;
  const api = useApi();

  const counts = useQuery({
    queryKey: ["applications", "counts"],
    queryFn: () => api.applicationCounts(),
  });
  const filled = COUNTED_STATUSES.filter((s) => s === status || (counts.data?.counts[s] ?? 0) > 0);
  const applications = useInfiniteQuery({
    queryKey: ["applications", status],
    queryFn: ({ pageParam }) =>
      api.listApplications(
        pageParam === null ? { status, limit: 50 } : { status, limit: 50, cursor: pageParam },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const items = applications.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      <PageHeader title="Applications" description="Every application by status.">
        <label className="text-sm sm:w-56">
          <span className="label">Status</span>
          <StatusSelect
            id="applications-status"
            value={status}
            counts={counts.data?.counts}
            onChange={(next) => {
              setParams({ status: next });
            }}
          />
        </label>
      </PageHeader>

      {counts.data !== undefined && (
        <nav aria-label="Applications by status" className="mb-5 flex flex-wrap gap-2">
          {filled.map((s) => (
            <Link
              key={s}
              to={`?status=${s}`}
              aria-current={s === status ? "page" : undefined}
              className={`btn ${s === status ? "border-accent bg-accent-soft text-accent-ink" : ""}`}
            >
              {STATUS_LABEL[s]}
              <span className="tabular-nums opacity-75">{counts.data.counts[s] ?? 0}</span>
            </Link>
          ))}
        </nav>
      )}
      {applications.isPending && <Loading />}
      {applications.isError && (
        <ErrorMessage error={applications.error} prefix="Could not load applications" />
      )}
      {applications.isSuccess && items.length === 0 && (
        <EmptyNote title="No applications with this status" />
      )}
      {items.length > 0 && (
        <div className="card overflow-hidden">
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Job</th>
                  <th className="w-20">Score</th>
                  <th className="hidden sm:table-cell">Status</th>
                  <th className="hidden w-36 md:table-cell">Updated</th>
                </tr>
              </thead>
              <tbody>
                {items.map(({ application, job }) => (
                  <tr key={application.jobId}>
                    <td className="min-w-0">
                      <Link
                        to={`/applications/${encodeURIComponent(application.jobId)}`}
                        className="font-medium text-ink hover:text-accent-ink hover:underline"
                      >
                        {job?.title ?? application.jobId}
                      </Link>
                      {job !== null && (
                        <span className="mt-0.5 block text-ink-muted">
                          {jobFacts(job, { brief: true }).join(" · ")}
                        </span>
                      )}
                    </td>
                    <td>
                      <ScoreBadge score={application.fit?.score} />
                    </td>
                    <td className="hidden sm:table-cell">
                      <StatusBadge status={application.status} />
                    </td>
                    <td className="hidden text-ink-muted md:table-cell">
                      {formatDate(application.updatedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {applications.hasNextPage && (
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            className="btn"
            disabled={applications.isFetchingNextPage}
            onClick={() => void applications.fetchNextPage()}
          >
            {applications.isFetchingNextPage ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
    </>
  );
}
