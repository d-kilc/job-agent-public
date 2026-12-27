import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  createFakeApi,
  makeApplication,
  makeFormQuestions,
  makeJob,
  makeOpenQuestion,
  makeQuestion,
  makeRevision,
  renderApp,
} from "../test/fake-api.tsx";

const fit = (score: number) => ({
  score,
  summary: "Strong match on payments.",
  strengths: ["Ledger experience"],
  gaps: [],
  dealBreakers: [],
  model: "test",
  scoredAt: "2026-12-10T02:00:00Z",
});

const relocate = makeQuestion({
  key: "question_2",
  label: "Are you willing to relocate?",
  kind: "select",
  options: [
    { label: "Yes", value: "yes" },
    { label: "No", value: "no" },
  ],
});
const formQuestions = (jobId: string) =>
  makeFormQuestions(jobId, [
    makeQuestion({
      key: "cover_letter_text",
      label: "Cover Letter",
      kind: "textarea",
      category: "cover_letter",
      required: false,
    }),
    makeQuestion(),
    relocate,
  ]);

/** Two jobs in review: the higher score waits on an open question, the lower one is clean. */
function seedQueue() {
  const high = makeJob({ externalId: "1001", title: "Staff Engineer, Payments" });
  const low = makeJob({ externalId: "1002", title: "Senior Software Engineer" });
  const open = makeOpenQuestion(relocate, [high.id]);
  return createFakeApi({
    jobs: [
      {
        job: high,
        application: makeApplication(high.id, "ready_for_review", {
          fit: fit(91),
          revisions: 1,
          openQuestionIds: [open.id],
        }),
      },
      {
        job: low,
        application: makeApplication(low.id, "ready_for_review", { fit: fit(74), revisions: 1 }),
      },
    ],
    revisions: [
      makeRevision(high.id, 1, {
        answers: [
          ...makeRevision(high.id, 1).answers,
          { key: "question_2", value: null, source: "open", sourceIds: [], ref: open.id },
        ],
      }),
      makeRevision(low.id, 1, {
        answers: [
          ...makeRevision(low.id, 1).answers,
          { key: "question_2", value: "yes", source: "bank", sourceIds: [], ref: "relocate" },
        ],
      }),
    ],
    questions: [formQuestions(high.id), formQuestions(low.id)],
    openQuestions: [open],
  });
}

const HIGH = "greenhouse:acme:1001";
const LOW = "greenhouse:acme:1002";

describe("review queue", () => {
  it("lists the queue by score with open-question and AI-draft badges, and opens the detail", async () => {
    const api = seedQueue();
    renderApp("/review", api);
    const rows = await screen.findAllByRole("row");
    expect(rows.slice(1).map((row) => within(row).getByRole("link").textContent)).toEqual([
      "Staff Engineer, Payments",
      "Senior Software Engineer",
    ]);
    const first = rows[1];
    if (first === undefined) throw new Error("no rows");
    expect(within(first).getByText("1 question for you")).toBeInTheDocument();
    expect(within(first).getByText("2 AI drafts")).toBeInTheDocument();
    expect(screen.getByText("2 ready · 0 on hold · 0 approved, not sent")).toBeInTheDocument();

    await userEvent.click(within(first).getByRole("link", { name: "Staff Engineer, Payments" }));
    expect(
      await screen.findByRole("heading", { name: "Staff Engineer, Payments" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 of 2")).toBeInTheDocument();
  });
});

describe("review detail", () => {
  it("shows the resume lines with their sources, the PDF preview and the fidelity summary", async () => {
    const api = seedQueue();
    renderApp(`/review/${encodeURIComponent(LOW)}`, api);
    expect(await screen.findByText("Led the ledger rewrite to 99.99% uptime.")).toBeInTheDocument();
    // The source bullet's text from the profile is on the line, the id beside it.
    const line = screen.getByText("Led the ledger rewrite to 99.99% uptime.");
    expect(line.getAttribute("title")).toMatch(/^acme-ledger-rewrite: /);
    expect(screen.getAllByText("acme-ledger-rewrite").length).toBeGreaterThan(0);
    expect(screen.getByText("Matches your profile")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Download resume" })).toHaveAttribute(
      "href",
      expect.stringContaining("rev-1/resume.pdf?attachment") as string,
    );
    const frame = await screen.findByTitle("Resume PDF");
    expect(frame.getAttribute("src")).toContain("rev-1/resume.pdf");
    expect(screen.getByText("Answer bank")).toBeInTheDocument();
    expect(screen.getAllByText("AI draft")).toHaveLength(2);
  });

  it("blocks approval while an open question waits and links to the questions page", async () => {
    const api = seedQueue();
    renderApp(`/review/${encodeURIComponent(HIGH)}`, api);
    const approve = await screen.findByRole("button", { name: "Approve" });
    expect(approve).toBeDisabled();
    const panel = screen.getByRole("region", { name: "1 question needs your answer" });
    expect(panel).toHaveTextContent("Are you willing to relocate?");
    expect(screen.getByText("Answer the open question to approve.")).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole("button", { name: "Answer" }));
    expect(screen.getByLabelText(/Are you willing to relocate\?/)).toHaveFocus();
    (document.activeElement as HTMLElement).blur();
    await userEvent.keyboard("a");
    expect(api.state.applications.get(HIGH)?.status).toBe("ready_for_review");
    expect(screen.getByRole("link", { name: "Answer once for every application" })).toHaveAttribute(
      "href",
      "/questions",
    );
  });

  it("asks you to confirm the form was not sent before re-approving after an unclear runner attempt", async () => {
    const job = makeJob({ externalId: "1003", title: "Platform Engineer" });
    const api = createFakeApi({
      jobs: [{ job, application: makeApplication(job.id, "needs_attention", { revisions: 1 }) }],
      revisions: [makeRevision(job.id, 1)],
      attempts: [
        {
          jobId: job.id,
          startedAt: "2026-12-15T10:00:00Z",
          owner: "runner-abc",
          revision: 1,
          finishedAt: "2026-12-15T10:20:00Z",
          outcome: "needs_attention",
          reason: "lease_expired",
          fieldKeys: [],
          evidence: "no result before the lease expired",
          artifacts: { beforeSubmit: null, afterSubmit: null, trace: null },
        },
      ],
    });
    renderApp(`/review/${encodeURIComponent(job.id)}`, api);
    const approve = await screen.findByRole("button", { name: "Approve" });
    expect(approve).toBeDisabled();
    expect(screen.getByText(/may have sent this application/)).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("I checked: it was not sent"));
    expect(approve).toBeEnabled();
    await userEvent.click(approve);
    await waitFor(() => {
      expect(api.state.applications.get(job.id)?.status).toBe("approved");
    });
  });

  it("approves with the keyboard, pins the revision and moves on to the next item", async () => {
    const api = seedQueue();
    renderApp(`/review/${encodeURIComponent(LOW)}`, api);
    await screen.findByRole("button", { name: "Approve" });
    await userEvent.keyboard("a");
    await waitFor(() => {
      expect(api.state.applications.get(LOW)?.status).toBe("approved");
    });
    expect(api.state.applications.get(LOW)?.approvedRevision).toBe(1);
    expect(api.state.calls).toContain(`approve ${LOW} 1`);
    // Nothing after it in the queue: back to the list.
    expect(await screen.findByRole("heading", { name: "Review queue" })).toBeInTheDocument();
  });

  it("saves an edited cover letter and edited answers as user revisions", async () => {
    const api = seedQueue();
    renderApp(`/review/${encodeURIComponent(LOW)}`, api);
    const letter = await screen.findByLabelText(/^Cover letter text/);
    await userEvent.clear(letter);
    await userEvent.type(letter, "Dear Acme,{enter}{enter}I shipped the ledger.");
    await userEvent.click(screen.getByRole("button", { name: "Save cover letter" }));
    await waitFor(() => {
      expect(api.state.revisions.get(LOW)).toHaveLength(2);
    });
    const second = api.state.revisions.get(LOW)?.[1];
    expect(second).toMatchObject({ rev: 2, source: "user", basedOn: 1 });
    expect(second?.edited).toEqual(["cover_letter", "answers"]);
    expect(second?.coverLetter?.paragraphs.map((p) => p.text)).toEqual([
      "Dear Acme,",
      "I shipped the ledger.",
    ]);
    expect(await screen.findByText("You edited cover letter + answers")).toBeInTheDocument();

    const why = await screen.findByLabelText(/Why Acme\?/);
    await userEvent.clear(why);
    await userEvent.type(why, "Because of the ledger work.");
    await userEvent.selectOptions(screen.getByLabelText(/Are you willing to relocate\?/), "no");
    await userEvent.click(screen.getByRole("button", { name: "Save answers" }));
    await waitFor(() => {
      expect(api.state.revisions.get(LOW)).toHaveLength(3);
    });
    const third = api.state.revisions.get(LOW)?.[2];
    expect(third?.answers.find((a) => a.key === "question_1")).toMatchObject({
      source: "user",
      value: "Because of the ledger work.",
    });
    expect(third?.answers.find((a) => a.key === "question_2")).toMatchObject({
      source: "user",
      value: "no",
    });
    expect(await screen.findAllByText("Your edit")).toHaveLength(3);
  });

  it("regenerates with feedback from the keyboard shortcut", async () => {
    const api = seedQueue();
    renderApp(`/review/${encodeURIComponent(LOW)}`, api);
    await screen.findByRole("button", { name: "Regenerate" });
    await userEvent.keyboard("r");
    await userEvent.type(screen.getByLabelText("What should change?"), "Lead with payments.");
    await userEvent.click(screen.getByRole("button", { name: "Regenerate with this feedback" }));
    await waitFor(() => {
      expect(api.state.applications.get(LOW)?.status).toBe("tailoring");
    });
    expect(api.state.applications.get(LOW)?.feedback).toBe("Lead with payments.");
  });

  it("asks before skipping, and keeps the reason", async () => {
    const api = seedQueue();
    renderApp(`/review/${encodeURIComponent(LOW)}`, api);
    await screen.findByRole("button", { name: "Skip" });
    await userEvent.keyboard("s");
    expect(api.state.applications.get(LOW)?.status).toBe("ready_for_review");
    await userEvent.type(screen.getByLabelText("Why skip it? (optional)"), "already in touch");
    await userEvent.click(screen.getByRole("button", { name: "Skip this job for good" }));
    await waitFor(() => {
      expect(api.state.applications.get(LOW)?.status).toBe("skipped");
    });
    expect(api.state.applications.get(LOW)?.history.at(-1)?.reason).toBe("already in touch");
  });

  it("moves between queue items with j and k", async () => {
    const api = seedQueue();
    renderApp(`/review/${encodeURIComponent(HIGH)}`, api);
    await screen.findByText("1 of 2");
    await userEvent.keyboard("j");
    expect(await screen.findByText("2 of 2")).toBeInTheDocument();
    await userEvent.keyboard("k");
    expect(await screen.findByText("1 of 2")).toBeInTheDocument();
  });

  it("offers the packet for applying by hand, then approves and records the submission", async () => {
    const api = seedQueue();
    renderApp(`/review/${encodeURIComponent(LOW)}`, api);
    await userEvent.click(await screen.findByRole("button", { name: "Apply by hand" }));
    const section = screen.getByRole("heading", { name: "Apply by hand" }).closest("section");
    if (section === null) throw new Error("no packet section");
    const packet = within(section);
    expect(packet.getByText("Why Acme?")).toBeInTheDocument();
    expect(packet.getByText("Because of the payments work.")).toBeInTheDocument();
    expect(packet.getByText("Are you willing to relocate?")).toBeInTheDocument();
    expect(packet.getByText("Yes")).toBeInTheDocument();
    expect(await packet.findByRole("link", { name: "Resume" })).toHaveAttribute(
      "href",
      expect.stringContaining("rev-1/resume.pdf") as string,
    );
    await userEvent.click(packet.getByRole("button", { name: "I applied: mark as submitted" }));
    await waitFor(() => {
      expect(api.state.applications.get(LOW)?.status).toBe("submitted");
    });
    expect(api.state.applications.get(LOW)?.approvedRevision).toBe(1);
    expect(api.state.applications.get(LOW)?.history.at(-1)).toMatchObject({
      from: "approved",
      to: "submitted",
      reason: "applied by hand (assisted mode)",
    });
  });

  it("says Approve sends nothing while no runner is active", async () => {
    renderApp(`/review/${encodeURIComponent(LOW)}`, seedQueue());
    expect(await screen.findByText(/Approve doesn't send anything yet/)).toBeInTheDocument();
  });

  it("keeps an approved application in the queue until you record it as sent", async () => {
    const api = seedQueue();
    renderApp(`/review/${encodeURIComponent(LOW)}`, api);
    await userEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => {
      expect(api.state.applications.get(LOW)?.status).toBe("approved");
    });
    cleanup();

    renderApp("/review", api);
    const list = within(await screen.findByRole("region", { name: "Approved, not sent yet" }));
    expect(await screen.findByText(/Nothing sends these for you yet/)).toBeInTheDocument();
    await userEvent.click(list.getByRole("link", { name: "Senior Software Engineer" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "I applied: mark as submitted" }),
    );
    expect(await screen.findByText("1 ready · 0 on hold · 0 approved, not sent")).toBeVisible();
    expect(api.state.applications.get(LOW)?.status).toBe("submitted");
  });

  it("warns that an active runner could send an approved application too", async () => {
    const api = seedQueue();
    await api.approve(LOW, { revision: 1, confirmNotSubmitted: false });
    const { settings } = api.state;
    api.state.settings = {
      ...settings,
      flags: { ...settings.flags, submissionsEnabled: true },
      runner: { ...settings.runner, lastHeartbeatAt: new Date().toISOString() },
    };
    renderApp(`/review/${encodeURIComponent(LOW)}?apply`, api);
    expect(await screen.findByText(/first turn off Submissions/)).toBeInTheDocument();
    expect(screen.getByText("Approved. The runner will send it.")).toBeInTheDocument();
  });

  it("counts the applications in each status and links to them", async () => {
    renderApp("/applications", seedQueue());
    const nav = within(await screen.findByRole("navigation", { name: "Applications by status" }));
    expect(nav.getByRole("link", { name: /^Ready for review\s*2$/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(nav.queryByRole("link", { name: /Submitted/ })).toBeNull();
  });
});

describe("applications on hold", () => {
  function seedHeld() {
    const job = makeJob({ externalId: "1004", title: "Platform Engineer" });
    return createFakeApi({
      jobs: [
        {
          job,
          application: makeApplication(job.id, "needs_attention", {
            fit: fit(80),
            revisions: 1,
            history: [
              {
                from: "tailoring",
                to: "needs_attention",
                at: "2026-12-15T11:00:00Z",
                actor: "system",
                reason: "fidelity_failed",
              },
            ],
          }),
        },
      ],
      revisions: [makeRevision(job.id, 1)],
      questions: [formQuestions(job.id)],
      fidelityReports: {
        [job.id]: {
          attempt: 2,
          passed: false,
          issues: [],
          judge: {
            model: "test",
            lines: [
              {
                document: "answers",
                path: "question_1",
                verdict: "exaggerated",
                reason: "One project, not a career.",
              },
              {
                document: "resume",
                path: "summary",
                verdict: "unsupported",
                reason: "No entry says this.",
              },
            ],
          },
        },
      },
    });
  }
  const HELD = "greenhouse:acme:1004";

  it("lists them in the queue with the reason", async () => {
    renderApp("/review", seedHeld());
    const section = await screen.findByRole("region", { name: "Needs attention" });
    expect(within(section).getByText("Some wording needs your check")).toBeInTheDocument();
    expect(within(section).getByRole("link", { name: "Platform Engineer" })).toHaveAttribute(
      "href",
      `/review/${encodeURIComponent(HELD)}`,
    );
  });

  it("points at each flagged line, tracks what you change and fills in the regenerate notes", async () => {
    const api = seedHeld();
    renderApp(`/review/${encodeURIComponent(HELD)}`, api);
    const panel = await screen.findByRole("region", { name: "Some wording needs your check" });
    expect(within(panel).getByText("2 to fix")).toBeInTheDocument();
    expect(within(panel).getByText("One project, not a career.")).toBeInTheDocument();

    await userEvent.click(within(panel).getByRole("button", { name: "Edit answer" }));
    const why = screen.getByLabelText(/Why Acme\?/);
    expect(why).toHaveFocus();
    await userEvent.clear(why);
    await userEvent.type(why, "One payments project taught me a lot.");
    await userEvent.click(screen.getByRole("button", { name: "Save answers" }));
    expect(await within(panel).findByText("Changed")).toBeInTheDocument();
    expect(within(panel).getByText("1 to fix")).toBeInTheDocument();

    await userEvent.click(
      within(panel).getByRole("button", { name: "Regenerate with these notes" }),
    );
    const notes = screen.getByLabelText("What should change?");
    expect((notes as HTMLTextAreaElement).value).toContain("No entry says this.");
    expect((notes as HTMLTextAreaElement).value).not.toContain("One project");
  });
});

describe("questions page", () => {
  it("answers an open question once and unblocks the waiting application", async () => {
    const api = seedQueue();
    renderApp("/questions", api);
    expect(
      await screen.findByRole("heading", { name: "Are you willing to relocate?" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("link", { name: "Staff Engineer, Payments at Acme" }),
    ).toHaveAttribute("href", `/review/${encodeURIComponent(HIGH)}`);
    await userEvent.selectOptions(screen.getByLabelText(/Your answer/), "yes");
    await userEvent.click(screen.getByRole("button", { name: "Save answer" }));
    expect(await screen.findByRole("status")).toHaveTextContent("1 waiting application updated");
    expect(api.state.openQuestions[0]?.status).toBe("answered");
    expect(api.state.applications.get(HIGH)?.openQuestionIds).toEqual([]);
    const latest = api.state.revisions.get(HIGH)?.at(-1);
    expect(latest).toMatchObject({ rev: 2, source: "user" });
    expect(latest?.answers.find((a) => a.key === "question_2")).toMatchObject({
      source: "bank",
      value: "yes",
    });

    await userEvent.selectOptions(screen.getByLabelText("Show"), "answered");
    expect(await screen.findByText(/saved as/)).toBeInTheDocument();
  });
});
