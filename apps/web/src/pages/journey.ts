import type { ApplicationListItem, ApplicationStatus } from "@job-agent/core";

/** Every status an application can have once it's sent. */
export const SENT_STATUSES = [
  "submitted",
  "interviewing",
  "offer",
  "rejected",
  "withdrawn",
] as const satisfies readonly ApplicationStatus[];

/** Where a sent application stands. `ended` is rejected or withdrawn. */
export type Stage = "waiting" | "interviewing" | "offer" | "ended";
export const STAGES: readonly Stage[] = ["waiting", "interviewing", "offer", "ended"];

/** One sent application, as the dashboard draws it. */
export interface Journey {
  jobId: string;
  title: string;
  company: string;
  stage: Stage;
  status: ApplicationStatus;
  /** The furthest stop reached: 0 applied, 1 interview, 2 offer. Kept after a rejection. */
  reached: 0 | 1 | 2;
  sentAt: string;
  changedAt: string;
  /** When the company first answered, with an interview or a rejection; null until then. */
  repliedAt: string | null;
}

const STAGE_OF: Partial<Record<ApplicationStatus, Stage>> = {
  submitted: "waiting",
  interviewing: "interviewing",
  offer: "offer",
  rejected: "ended",
  withdrawn: "ended",
};

/** Changes that mean the company answered. Withdrawing is your own move. */
const REPLIES: ReadonlySet<ApplicationStatus> = new Set(["interviewing", "offer", "rejected"]);

/** Null for an application that hasn't been sent. */
export function toJourney({
  application,
  job,
}: Pick<ApplicationListItem, "application" | "job">): Journey | null {
  const stage = STAGE_OF[application.status];
  if (stage === undefined) return null;
  const visited = new Set(application.history.map((change) => change.to));
  return {
    jobId: application.jobId,
    title: job?.title ?? application.jobId,
    company: job?.companyName ?? "Unknown company",
    stage,
    status: application.status,
    reached: visited.has("offer") ? 2 : visited.has("interviewing") ? 1 : 0,
    sentAt:
      application.history.find((change) => change.to === "submitted")?.at ?? application.updatedAt,
    changedAt: application.history.at(-1)?.at ?? application.updatedAt,
    repliedAt: application.history.find((change) => REPLIES.has(change.to))?.at ?? null,
  };
}

export interface CompanyJourneys {
  company: string;
  journeys: Journey[];
}

const RANK: Record<Stage, number> = { offer: 0, interviewing: 1, waiting: 2, ended: 3 };

function byProgress(a: Journey, b: Journey): number {
  return RANK[a.stage] - RANK[b.stage] || b.changedAt.localeCompare(a.changedAt);
}

/** One group per company; the furthest along first, then the latest news. */
export function byCompany(journeys: readonly Journey[]): CompanyJourneys[] {
  const groups = new Map<string, Journey[]>();
  for (const journey of [...journeys].sort(byProgress)) {
    groups.set(journey.company, [...(groups.get(journey.company) ?? []), journey]);
  }
  return [...groups].map(([company, items]) => ({ company, journeys: items }));
}

export interface Week {
  /** Monday, local time. */
  start: Date;
  /** Oldest first, so a new application lands on top of the stack. */
  journeys: Journey[];
}

function mondayOf(date: Date, weeksBack = 0): Date {
  const daysSinceMonday = (date.getDay() + 6) % 7;
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() - daysSinceMonday - weeksBack * 7,
  );
}

/** The last `count` weeks, oldest first, empty ones included. */
export function byWeek(journeys: readonly Journey[], now: Date, count: number): Week[] {
  const sorted = [...journeys].sort((a, b) => a.sentAt.localeCompare(b.sentAt));
  return Array.from({ length: count }, (_, i) => {
    const start = mondayOf(now, count - 1 - i);
    return {
      start,
      journeys: sorted.filter(
        (journey) => mondayOf(new Date(journey.sentAt)).getTime() === start.getTime(),
      ),
    };
  });
}

/** Whole local days between two moments. */
export function daysBetween(from: string, to: string | Date): number {
  const now = new Date(to);
  const a = new Date(from);
  const start = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((end.getTime() - start.getTime()) / 86_400_000));
}

export interface Replies {
  sent: number;
  replied: number;
  interviews: number;
  /** Days from sending to the first answer; null until one comes. */
  days: { median: number; fastest: number; slowest: number } | null;
}

export function replyStats(journeys: readonly Journey[]): Replies {
  const days = journeys
    .flatMap((j) => (j.repliedAt === null ? [] : [daysBetween(j.sentAt, j.repliedAt)]))
    .sort((a, b) => a - b);
  const fastest = days[0];
  const slowest = days.at(-1);
  const upper = days[Math.floor(days.length / 2)];
  const lower = days[Math.floor((days.length - 1) / 2)];
  return {
    sent: journeys.length,
    replied: days.length,
    interviews: journeys.filter((j) => j.reached > 0).length,
    days:
      fastest === undefined || slowest === undefined || upper === undefined || lower === undefined
        ? null
        : { median: Math.round((lower + upper) / 2), fastest, slowest },
  };
}

/** Two weeks without news is when a follow-up is worth sending. */
export const QUIET_DAYS = 14;

export function isQuiet(journey: Journey, now: Date): boolean {
  return (
    (journey.stage === "waiting" || journey.stage === "interviewing") &&
    daysBetween(journey.changedAt, now) >= QUIET_DAYS
  );
}

/** Open applications with no news for `QUIET_DAYS`, the longest silence first. */
export function goneQuiet(journeys: readonly Journey[], now: Date): Journey[] {
  return journeys
    .filter((journey) => isQuiet(journey, now))
    .sort((a, b) => a.changedAt.localeCompare(b.changedAt));
}
