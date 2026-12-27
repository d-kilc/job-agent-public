import type { ApplicationListItem, ApplicationStatus } from "@job-agent/core";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import type { ApiClient } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import { STATUS_LABEL, formatDate } from "../components/format.ts";
import { EmptyNote, ErrorMessage, Loading, PageHeader, Section } from "../components/ui.tsx";
import {
  SENT_STATUSES,
  QUIET_DAYS,
  STAGES,
  byCompany,
  byWeek,
  daysBetween,
  goneQuiet,
  replyStats,
  toJourney,
  type CompanyJourneys,
  type Journey,
  type Stage,
} from "./journey.ts";

const STAGE_LABEL: Record<Stage, string> = {
  waiting: "Waiting to hear",
  interviewing: "Interviewing",
  offer: "Offers",
  ended: "Ended",
};
const STAGE_FILL: Record<Stage, string> = {
  waiting: "bg-stage-waiting",
  interviewing: "bg-stage-interviewing",
  offer: "bg-stage-offer",
  ended: "bg-stage-ended",
};
const STOPS = ["Applied", "Interview", "Offer"] as const;
const WEEKS = 8;
/** Taller stacks end in a "+N", so one busy week can't stretch the card. */
const MAX_STACK = 10;
/** The nudge lists the longest silences; the rest are counted. */
const MAX_QUIET = 5;

async function listAll(api: ApiClient, status: ApplicationStatus): Promise<ApplicationListItem[]> {
  const items: ApplicationListItem[] = [];
  let cursor: string | undefined;
  do {
    const page = await api.listApplications({
      status,
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return items;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/** The home page: what you've sent, how far each one got, and what waits on you. */
export function DashboardPage() {
  const api = useApi();
  const sent = useQueries({
    queries: SENT_STATUSES.map((status) => ({
      queryKey: ["applications", "sent", status],
      queryFn: () => listAll(api, status),
    })),
    combine: (results) => ({
      items: results.flatMap((result) => result.data ?? []),
      isPending: results.some((result) => result.isPending),
      error: results.find((result) => result.isError)?.error ?? null,
    }),
  });
  const now = new Date();
  const journeys = sent.items.flatMap((item) => toJourney(item) ?? []);
  const companies = byCompany(journeys);
  const loaded = !sent.isPending && sent.error === null;

  return (
    <>
      <PageHeader
        title="Dashboard"
        description={
          loaded && journeys.length > 0
            ? `You've sent ${plural(journeys.length, "application")} to ${plural(companies.length, "company", "companies")}.`
            : undefined
        }
      />
      <NextUp />
      {sent.isPending && <Loading />}
      {sent.error !== null && (
        <ErrorMessage error={sent.error} prefix="Could not load your applications" />
      )}
      {loaded && journeys.length === 0 && (
        <EmptyNote
          title="Nothing sent yet"
          action={
            <Link to="/review" className="btn btn-primary">
              Open the review queue
            </Link>
          }
        >
          Once you mark an application as submitted, you can follow its progress here.
        </EmptyNote>
      )}
      {loaded && journeys.length > 0 && (
        <div className="space-y-4">
          <Totals journeys={journeys} />
          <GoneQuiet journeys={goneQuiet(journeys, now)} now={now} />
          <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:items-start">
            <Journeys companies={companies} now={now} />
            <div className="space-y-4">
              <HearingBack journeys={journeys} now={now} />
              <Weeks journeys={journeys} now={now} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** What waits on you before anything else can be sent; nothing when you're caught up. */
function NextUp() {
  const api = useApi();
  const counts = useQuery({
    queryKey: ["applications", "counts"],
    queryFn: () => api.applicationCounts(),
  });
  const waiting = [
    { status: "ready_for_review", label: "ready to review" },
    { status: "needs_attention", label: "on hold" },
    { status: "approved", label: "approved, not sent" },
  ] as const;
  const items = waiting.flatMap(({ status, label }) => {
    const count = counts.data?.counts[status] ?? 0;
    return count === 0 ? [] : [`${String(count)} ${label}`];
  });
  if (items.length === 0) return null;
  return (
    <Link
      to="/review"
      className="card mb-4 flex items-center justify-between gap-3 px-4 py-3 text-sm transition-colors hover:bg-surface-muted sm:px-5"
    >
      <span className="text-ink-soft">
        <span className="font-semibold text-ink">Next up:</span> {items.join(" · ")}
      </span>
      <span className="shrink-0 font-medium text-accent-ink">Review →</span>
    </Link>
  );
}

/** The four numbers; their colours and marks are the key to the squares below. */
function Totals({ journeys }: { journeys: Journey[] }) {
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
      {STAGES.map((stage) => (
        <div key={stage} className="card p-4">
          <dt className="flex items-center gap-2 text-sm text-ink-muted">
            <StageMark stage={stage} />
            {STAGE_LABEL[stage]}
          </dt>
          <dd className="mt-1 text-3xl font-semibold tracking-tight text-ink">
            {journeys.filter((journey) => journey.stage === stage).length}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** The nudge: open applications with no news for two weeks, and what to do about them. */
function GoneQuiet({ journeys, now }: { journeys: Journey[]; now: Date }) {
  if (journeys.length === 0) return null;
  const more = journeys.length - MAX_QUIET;
  return (
    <section className="card border-warning-line p-4 text-sm sm:px-5">
      <h2 className="text-base font-semibold text-ink">Gone quiet</h2>
      <p className="mt-0.5 text-ink-muted">
        No news for {QUIET_DAYS} days or more. Send a follow-up, or open one to record what you
        heard.
      </p>
      <ul className="mt-3 space-y-2">
        {journeys.slice(0, MAX_QUIET).map((journey) => (
          <li key={journey.jobId} className="flex items-baseline justify-between gap-4">
            <span className="min-w-0 text-ink-soft">
              <span className="font-medium text-ink">{journey.company}</span>{" "}
              <Link to={`/applications/${encodeURIComponent(journey.jobId)}`} className="link">
                {journey.title}
              </Link>
            </span>
            <span className="shrink-0 text-ink-muted tabular-nums">
              {plural(daysBetween(journey.changedAt, now), "day")}
              {journey.stage === "interviewing" && " since interviewing"}
            </span>
          </li>
        ))}
      </ul>
      {more > 0 && <p className="mt-2 text-ink-muted">And {more} more below.</p>}
    </section>
  );
}

/** How often companies answer, and how long they take. */
function HearingBack({ journeys, now }: { journeys: Journey[]; now: Date }) {
  const { sent, replied, interviews, days } = replyStats(journeys);
  if (days === null) {
    const longest = Math.max(...journeys.map((journey) => daysBetween(journey.sentAt, now)));
    return (
      <Section title="Hearing back">
        <p className="text-sm text-ink-soft">
          No replies recorded yet.{" "}
          {longest > 0 && `Your oldest application went out ${plural(longest, "day")} ago.`}
        </p>
      </Section>
    );
  }
  const percent = Math.round((replied / sent) * 100);
  return (
    <Section title="Hearing back">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-3xl font-semibold tracking-tight text-ink">{percent}%</span>
        <span className="text-sm text-ink-muted">
          {replied} of {sent} got a reply
        </span>
      </p>
      <svg
        aria-hidden="true"
        viewBox="0 0 100 2"
        preserveAspectRatio="none"
        className="mt-2 h-2 w-full rounded-full bg-surface-muted"
      >
        <rect width={percent} height="2" className="fill-stage-waiting" />
      </svg>
      <dl className="mt-4 space-y-2 text-sm">
        <Fact label="Led to an interview" value={`${String(interviews)} of ${String(sent)}`} />
        <Fact label="Typical time to reply" value={plural(days.median, "day")} />
        {replied > 1 && (
          <Fact
            label="Fastest and slowest"
            value={`${String(days.fastest)} and ${plural(days.slowest, "day")}`}
          />
        )}
      </dl>
    </Section>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="font-medium text-ink tabular-nums">{value}</dd>
    </div>
  );
}

/** A stage as a small square: the colour is backed by a shape, so it never carries it alone. */
function StageMark({ stage }: { stage: Stage }) {
  return (
    <span
      aria-hidden="true"
      className={`flex size-4 shrink-0 items-center justify-center rounded text-white ${STAGE_FILL[stage]}`}
    >
      <StageGlyph stage={stage} />
    </span>
  );
}

function StageGlyph({ stage }: { stage: Stage }) {
  const path = {
    waiting: null,
    interviewing: "M3 4h6M3 7h4",
    offer: "M2.8 6.3 5 8.5l4.2-5",
    ended: "m3.5 3.5 5 5m0-5-5 5",
  }[stage];
  if (path === null) return null;
  return (
    <svg viewBox="0 0 12 12" className="size-3" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d={path} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Journeys({ companies, now }: { companies: CompanyJourneys[]; now: Date }) {
  return (
    <Section title="Where each one stands">
      <ul className="divide-y divide-line">
        {companies.map(({ company, journeys }) => (
          <li key={company} className="flex gap-3 py-4 first:pt-1 last:pb-0 sm:gap-4">
            <span
              aria-hidden="true"
              className="tone-neutral flex size-9 shrink-0 items-center justify-center rounded-lg font-semibold"
            >
              {company.charAt(0).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-ink">{company}</h3>
              <ul className="mt-1 space-y-4">
                {journeys.map((journey) => (
                  <JourneyRow key={journey.jobId} journey={journey} now={now} />
                ))}
              </ul>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function JourneyRow({ journey, now }: { journey: Journey; now: Date }) {
  return (
    <li className="grid gap-x-6 gap-y-2 sm:grid-cols-[minmax(0,1fr)_13rem] sm:items-center">
      <div className="min-w-0 text-sm">
        <Link
          to={`/applications/${encodeURIComponent(journey.jobId)}`}
          className="text-ink hover:text-accent-ink hover:underline"
        >
          {journey.title}
        </Link>
        <p className="text-ink-muted">{news(journey, now)}</p>
      </div>
      <Track journey={journey} />
    </li>
  );
}

/** "Applied Dec 24, 2026 · waiting 3 days", or the latest news once there is some. */
function news(journey: Journey, now: Date): string {
  if (journey.stage !== "waiting") {
    return `${STATUS_LABEL[journey.status]} ${formatDate(journey.changedAt)}`;
  }
  const days = daysBetween(journey.sentAt, now);
  return days === 0 ? "Applied today" : `Applied ${plural(days, "day")} ago`;
}

/** Applied → Interview → Offer, filled as far as it got; a cross marks where it ended. */
function Track({ journey }: { journey: Journey }) {
  const { reached, stage, status } = journey;
  const summary = `Got to: ${STOPS[reached]}${stage === "ended" ? `, then ${STATUS_LABEL[status].toLowerCase()}` : ""}`;
  return (
    <div role="img" aria-label={summary} className="grid max-w-60 grid-cols-3">
      {STOPS.map((stop, index) => {
        const done = index <= reached;
        const crossed = stage === "ended" && index === Math.min(reached + 1, STOPS.length - 1);
        const fill = done && !crossed ? STAGE_FILL[stage] : "bg-surface";
        return (
          <div key={stop} className="relative flex flex-col items-center gap-1">
            {index > 0 && (
              <span
                className={`absolute top-[7px] right-1/2 h-0.5 w-full ${done ? STAGE_FILL[stage] : "bg-line"}`}
              />
            )}
            <span
              className={`relative z-10 flex size-4 items-center justify-center rounded-full ${
                crossed
                  ? "bg-stage-ended text-white"
                  : done
                    ? fill
                    : "border-2 border-line-strong bg-surface"
              }`}
            >
              {crossed && <StageGlyph stage="ended" />}
            </span>
            <span className={`text-xs ${done ? "text-ink-soft" : "text-ink-muted"}`}>{stop}</span>
          </div>
        );
      })}
    </div>
  );
}

/** One square per application, stacked in the week it was sent and coloured by where it stands. */
function Weeks({ journeys, now }: { journeys: Journey[]; now: Date }) {
  // On hover or focus the line under the chart names the square.
  const [active, setActive] = useState<Journey | null>(null);
  const weeks = byWeek(journeys, now, WEEKS);
  const thisWeek = weeks.at(-1)?.journeys.length ?? 0;
  const label = (journey: Journey) =>
    `${journey.company}, ${journey.title}: ${STATUS_LABEL[journey.status]}`;
  return (
    <Section title="Sent each week">
      <p className="-mt-2 mb-4 text-sm text-ink-muted">
        {plural(thisWeek, "application")} this week. Each square is one.
      </p>
      <ol className="grid min-h-28 grid-cols-8 border-b border-line">
        {weeks.map((week) => {
          const shown = week.journeys.slice(0, MAX_STACK);
          const more = week.journeys.length - shown.length;
          return (
            <li
              key={week.start.toISOString()}
              aria-label={`Week of ${formatDate(week.start.toISOString())}: ${String(week.journeys.length)} sent`}
              className="flex flex-col-reverse items-center gap-0.5 pb-1"
            >
              {shown.map((journey) => (
                <Link
                  key={journey.jobId}
                  to={`/applications/${encodeURIComponent(journey.jobId)}`}
                  aria-label={label(journey)}
                  onMouseEnter={() => {
                    setActive(journey);
                  }}
                  onMouseLeave={() => {
                    setActive(null);
                  }}
                  onFocus={() => {
                    setActive(journey);
                  }}
                  onBlur={() => {
                    setActive(null);
                  }}
                  className={`flex size-6 items-center justify-center rounded text-white transition-opacity hover:opacity-80 ${STAGE_FILL[journey.stage]}`}
                >
                  <StageGlyph stage={journey.stage} />
                </Link>
              ))}
              {more > 0 && <span className="text-xs text-ink-muted">+{more}</span>}
            </li>
          );
        })}
      </ol>
      <div aria-hidden="true" className="mt-1.5 flex justify-between text-xs text-ink-muted">
        <span>{shortDate(weeks[0]?.start ?? now)}</span>
        <span>This week</span>
      </div>
      <p className="mt-3 min-h-10 text-sm text-ink-soft max-lg:hidden">
        {active === null ? "Point at a square to see the job, or click to open it." : label(active)}
      </p>
    </Section>
  );
}

function shortDate(date: Date): string {
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
