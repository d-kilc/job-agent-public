import type { ApplicationListItem, ApplicationsQuery } from "@job-agent/core";

/** The queue is one page: more than a hundred items waiting means something else is wrong. */
export const QUEUE_QUERY: ApplicationsQuery = { status: "ready_for_review", limit: 100 };
export const QUEUE_KEY = ["applications", "queue"] as const;

/** Highest score first; ties by age so the order is stable between visits. */
export function sortQueue(items: readonly ApplicationListItem[]): ApplicationListItem[] {
  return [...items].sort(
    (a, b) =>
      (b.application.fit?.score ?? -1) - (a.application.fit?.score ?? -1) ||
      a.application.updatedAt.localeCompare(b.application.updatedAt),
  );
}
