import { toJobRecord, type ApplicationStatus } from "@job-agent/core";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createFakeApi, makeApplication, makeJob, renderApp } from "../test/fake-api.tsx";
import {
  byCompany,
  byWeek,
  daysBetween,
  goneQuiet,
  replyStats,
  toJourney,
  type Journey,
} from "./journey.ts";

function sent(id: string, companyName: string, steps: [ApplicationStatus, string][]) {
  const job = makeJob({ externalId: id, companyName, title: `Engineer ${id}` });
  const history = steps.map(([to, at], i) => ({
    from: steps[i - 1]?.[0] ?? ("approved" as const),
    to,
    at,
    actor: "user" as const,
  }));
  const status = steps.at(-1)?.[0] ?? "submitted";
  return { job, application: makeApplication(job.id, status, { history }) };
}

const SEED = [
  sent("1", "Acme", [["submitted", "2026-12-01T15:00:00Z"]]),
  sent("2", "Acme", [
    ["submitted", "2026-12-02T15:00:00Z"],
    ["interviewing", "2026-12-08T15:00:00Z"],
    ["rejected", "2026-12-12T15:00:00Z"],
  ]),
  sent("3", "Globex", [
    ["submitted", "2026-12-09T15:00:00Z"],
    ["interviewing", "2026-12-14T15:00:00Z"],
  ]),
];
const journeys = SEED.map((seed) => toJourney({ ...seed, job: toJobRecord(seed.job) })).filter(
  (journey): journey is Journey => journey !== null,
);

describe("journeys", () => {
  it("keeps how far an application got after it ended, and when it was sent", () => {
    expect(journeys[1]).toMatchObject({
      stage: "ended",
      status: "rejected",
      reached: 1,
      sentAt: "2026-12-02T15:00:00Z",
      changedAt: "2026-12-12T15:00:00Z",
    });
    const unsent = makeApplication("greenhouse:acme:9", "approved");
    expect(toJourney({ application: unsent, job: null })).toBeNull();
  });

  it("groups by company with the furthest along first", () => {
    expect(byCompany(journeys).map((g) => [g.company, g.journeys.length])).toEqual([
      ["Globex", 1],
      ["Acme", 2],
    ]);
  });

  it("stacks applications in the week they were sent, empty weeks included", () => {
    const weeks = byWeek(journeys, new Date("2026-12-16T18:00:00Z"), 4);
    expect(weeks.map((week) => week.journeys.length)).toEqual([0, 2, 1, 0]);
    expect(weeks[0]?.start.getDay()).toBe(1);
  });

  it("measures replies: interviews and rejections count, withdrawing doesn't", () => {
    const { job, application } = sent("4", "Initech", [
      ["submitted", "2026-12-01T15:00:00Z"],
      ["withdrawn", "2026-12-03T15:00:00Z"],
    ]);
    const withdrawn = toJourney({ job: toJobRecord(job), application });
    if (withdrawn === null) throw new Error("not sent");
    expect(replyStats([...journeys, withdrawn])).toEqual({
      sent: 4,
      replied: 2,
      interviews: 2,
      days: { median: 6, fastest: 5, slowest: 6 },
    });
    expect(replyStats([withdrawn]).days).toBeNull();
  });

  it("nudges after 14 days without news, longest first, and never about ended ones", () => {
    const quiet = (at: string) => goneQuiet(journeys, new Date(at)).map((j) => j.title);
    expect(quiet("2026-12-14T15:00:00Z")).toEqual([]);
    expect(quiet("2026-12-15T15:00:00Z")).toEqual(["Engineer 1"]);
    expect(quiet("2026-12-28T15:00:00Z")).toEqual(["Engineer 1", "Engineer 3"]);
  });

  it("counts whole days", () => {
    expect(daysBetween("2026-12-15T18:00:00Z", new Date("2026-12-16T18:00:00Z"))).toBe(1);
    expect(daysBetween("2026-12-16T18:00:00Z", new Date("2026-12-16T18:00:00Z"))).toBe(0);
  });
});

describe("dashboard", () => {
  it("shows totals, each application's progress, and what waits on you", async () => {
    const ready = makeJob({ externalId: "7", title: "Not sent" });
    renderApp(
      "/",
      createFakeApi({
        jobs: [...SEED, { job: ready, application: makeApplication(ready.id, "ready_for_review") }],
      }),
    );
    expect(await screen.findByText("You've sent 3 applications to 2 companies.")).toBeVisible();
    expect(await screen.findByRole("link", { name: /Next up: 1 ready to review/ })).toBeVisible();
    const total = (label: string) =>
      screen.getAllByText(label).find((el) => el.tagName === "DT")?.nextElementSibling?.textContent;
    expect(["Waiting to hear", "Interviewing", "Offers", "Ended"].map(total)).toEqual([
      "1",
      "1",
      "0",
      "1",
    ]);
    const section = screen
      .getByRole("heading", { name: "Where each one stands" })
      .closest("section");
    if (section === null) throw new Error("no section");
    expect(
      within(section).getByRole("img", { name: "Got to: Interview, then rejected" }),
    ).toBeVisible();
    expect(within(section).getByRole("link", { name: "Engineer 3" })).toHaveAttribute(
      "href",
      `/applications/${encodeURIComponent("greenhouse:acme:3")}`,
    );
    expect(screen.queryByText("Not sent")).toBeNull();
    expect(screen.getByText("67%")).toBeVisible();
    expect(screen.getByText("2 of 3 got a reply")).toBeVisible();
    expect(screen.getByText("Typical time to reply").nextElementSibling).toHaveTextContent(
      "6 days",
    );
  });
});
