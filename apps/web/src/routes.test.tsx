import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createFakeApi, makeApplication, makeEmail, makeJob, renderApp } from "./test/fake-api.tsx";

describe("app routes", () => {
  it("opens on the dashboard", async () => {
    renderApp("/", createFakeApi({}));
    expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeInTheDocument();
    expect(await screen.findByText("Nothing sent yet")).toBeInTheDocument();
  });

  it("navigates between sections from the main nav and shows who is signed in", async () => {
    renderApp("/review", createFakeApi({}));
    expect(screen.getByText("owner@example.com")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Applications" }));
    expect(await screen.findByRole("heading", { name: "Applications" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Jobs" }));
    expect(await screen.findByRole("heading", { name: "Jobs" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Settings" }));
    expect(await screen.findByRole("heading", { name: "Settings" })).toBeInTheDocument();
  });

  it("signs out through the session", async () => {
    let signedOut = false;
    renderApp("/review", createFakeApi({}), {
      email: null,
      signOut: () => {
        signedOut = true;
      },
    });
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(signedOut).toBe(true);
  });
});

describe("jobs page", () => {
  it("lists jobs in the chosen status with their reasons and promotes one to tailoring", async () => {
    const low = makeJob({ externalId: "1" });
    const filtered = makeJob({ externalId: "2", title: "Engineering Intern" });
    const api = createFakeApi({
      jobs: [
        {
          job: low,
          application: makeApplication(low.id, "below_threshold", {
            fit: {
              score: 55,
              summary: "Partial overlap with the stack.",
              strengths: [],
              gaps: ["No Go"],
              dealBreakers: [],
              model: "test",
              scoredAt: "2026-12-10T02:00:00Z",
            },
          }),
        },
        {
          job: filtered,
          application: makeApplication(filtered.id, "filtered_out", {
            filterReasons: ["title contains excluded keyword: intern"],
          }),
        },
      ],
    });
    renderApp("/jobs", api);

    // The default view is below_threshold.
    expect(await screen.findByText("Senior Software Engineer")).toBeInTheDocument();
    expect(screen.getByText("Partial overlap with the stack.")).toBeInTheDocument();
    expect(screen.queryByText("Engineering Intern")).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("Status"), "filtered_out");
    expect(await screen.findByText("Engineering Intern")).toBeInTheDocument();
    expect(screen.getByText("title contains excluded keyword: intern")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Write an application" }));
    expect(await screen.findByText("Tailoring")).toBeInTheDocument();
    expect(api.state.applications.get(filtered.id)?.status).toBe("tailoring");
    expect(api.state.calls).toContain(`promoteJob ${filtered.id}`);
  });

  it("filters by company token through the URL", async () => {
    const acme = makeJob({ externalId: "1", companyToken: "acme" });
    const other = makeJob({ externalId: "2", companyToken: "globex", companyName: "Globex" });
    const api = createFakeApi({
      jobs: [
        { job: acme, application: makeApplication(acme.id, "scored") },
        { job: other, application: makeApplication(other.id, "scored") },
      ],
    });
    const router = renderApp("/jobs?company=globex&status=scored", api);
    expect(await screen.findByText(/Globex/)).toBeInTheDocument();
    expect(screen.queryByText(/Acme/)).not.toBeInTheDocument();
    expect(router.state.location.search).toBe("?company=globex&status=scored");
  });
});

describe("applications", () => {
  it("lists applications by status and opens the detail with its timeline and actions", async () => {
    const job = makeJob();
    const application = makeApplication(job.id, "submitted", {
      history: [
        { from: "discovered", to: "scored", at: "2026-12-10T01:00:00Z", actor: "system" },
        { from: "scored", to: "tailoring", at: "2026-12-10T02:00:00Z", actor: "system" },
        {
          from: "tailoring",
          to: "submitted",
          at: "2026-12-11T02:00:00Z",
          actor: "user",
          reason: "applied by hand",
        },
      ],
    });
    const api = createFakeApi({ jobs: [{ job, application }] });
    renderApp("/applications?status=submitted", api);

    const row = await screen.findByRole("row", { name: /Senior Software Engineer/ });
    await userEvent.click(within(row).getByRole("link", { name: "Senior Software Engineer" }));

    expect(
      await screen.findByRole("heading", { name: "Senior Software Engineer" }),
    ).toBeInTheDocument();
    expect(screen.getByText("applied by hand")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View posting" })).toHaveAttribute(
      "href",
      job.postingUrl,
    );
    // A short summary first; the sanitised description is rendered as HTML on request.
    expect(screen.getByText("Build payment systems in TypeScript.")).toBeInTheDocument();
    expect(screen.queryByText("TypeScript")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show full description" }));
    expect(screen.getByText("TypeScript").tagName).toBe("B");
    await userEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.queryByText("TypeScript")).not.toBeInTheDocument();

    // Manual outcomes allowed from submitted; never approved or submitting.
    expect(screen.getByRole("button", { name: "Mark interviewing" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /approved/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /submitting/i })).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Reason (optional)"), "recruiter call");
    await userEvent.click(screen.getByRole("button", { name: "Mark interviewing" }));
    expect(await screen.findByText("recruiter call")).toBeInTheDocument();
    expect(api.state.applications.get(job.id)?.status).toBe("interviewing");
  });

  it("skips from ready_for_review and surfaces a conflict", async () => {
    const job = makeJob();
    const api = createFakeApi({
      jobs: [{ job, application: makeApplication(job.id, "ready_for_review") }],
    });
    renderApp(`/applications/${encodeURIComponent(job.id)}`, api);
    await userEvent.click(await screen.findByRole("button", { name: "Skip" }));
    // Skipping can't be undone, so it takes a second click.
    expect(api.state.applications.get(job.id)?.status).toBe("ready_for_review");
    await userEvent.click(screen.getByRole("button", { name: "Skip for good" }));
    expect(api.state.applications.get(job.id)?.status).toBe("skipped");
    expect(await screen.findByText("Nothing to do by hand from skipped.")).toBeInTheDocument();
  });
});

describe("runner attempts", () => {
  it("shows each attempt with its outcome, evidence and screenshots on the application page", async () => {
    const job = makeJob();
    const application = makeApplication(job.id, "needs_attention", { revisions: 1 });
    const api = createFakeApi({
      jobs: [{ job, application }],
      attempts: [
        {
          jobId: job.id,
          startedAt: "2026-12-15T10:00:00Z",
          owner: "runner-abc",
          revision: 1,
          finishedAt: "2026-12-15T10:02:00Z",
          outcome: "needs_attention",
          reason: "form_changed",
          fieldKeys: ["question_9"],
          evidence: "required field question_9 is not in the plan",
          artifacts: {
            beforeSubmit: "attempts/greenhouse/acme/1001/2026-12-15T10:00:00Z/before-submit.png",
            afterSubmit: null,
            trace: null,
          },
        },
      ],
    });
    renderApp(`/applications/${encodeURIComponent(job.id)}`, api);
    expect(await screen.findByRole("heading", { name: "Runner attempts" })).toBeInTheDocument();
    expect(screen.getAllByText("Needs attention").length).toBeGreaterThan(1);
    expect(screen.getByText("(form changed)", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("required field question_9 is not in the plan")).toBeInTheDocument();
    expect(screen.getByText("Fields: question_9")).toBeInTheDocument();
    expect(await screen.findByRole("img", { name: "Before submit screenshot" })).toHaveAttribute(
      "src",
      expect.stringContaining("before-submit.png") as string,
    );
  });
});

describe("emails", () => {
  it("shows an application's emails as text, and applies a suggested status only on click", async () => {
    const job = makeJob();
    const application = makeApplication(job.id, "needs_attention");
    const api = createFakeApi({
      jobs: [{ job, application }],
      emails: [
        makeEmail({
          id: "ses-9",
          jobId: job.id,
          matchedBy: "company_title",
          kind: "confirmation",
          subject: "Thank you for applying to Acme",
          excerpt: "<b>Thanks</b> for applying!",
          action: {
            type: "suggested",
            to: "submitted",
            why: "this email suggests the form was sent during the unclear runner attempt",
          },
        }),
      ],
    });
    renderApp(`/applications/${encodeURIComponent(job.id)}`, api);
    expect(await screen.findByRole("heading", { name: "Emails" })).toBeInTheDocument();
    // Rendered as text: the markup shows literally, nothing is bold.
    expect(screen.getByText("<b>Thanks</b> for applying!")).toBeInTheDocument();
    expect(api.state.applications.get(job.id)?.status).toBe("needs_attention");
    await userEvent.click(screen.getByRole("button", { name: "Apply: mark submitted" }));
    expect(api.state.applications.get(job.id)?.status).toBe("submitted");
    expect(api.state.applications.get(job.id)?.history.at(-1)?.reason).toBe("from email ses-9");
  });

  it("lists unmatched emails, links one to an application, and dismisses another", async () => {
    const job = makeJob();
    const api = createFakeApi({
      jobs: [{ job, application: makeApplication(job.id, "submitted") }],
      emails: [
        makeEmail({ id: "ses-1", candidates: [job.id] }),
        makeEmail({ id: "ses-2", subject: "Engineering Weekly", kind: "other", companyHint: null }),
      ],
    });
    renderApp("/inbox", api);
    expect(await screen.findByRole("heading", { name: "Inbox" })).toBeInTheDocument();
    const first = await screen.findByRole("article", { name: "Email: Your application to Acme" });
    const select = within(first).getByLabelText("Link to application");
    await within(first).findByRole("option", { name: /Acme – Senior Software Engineer/ });
    expect(select).toHaveValue(job.id);
    await userEvent.click(within(first).getByRole("button", { name: "Link" }));
    expect(api.state.calls).toContain(`linkEmail ses-1 ${job.id}`);
    expect(api.state.applications.get(job.id)?.status).toBe("submitted");

    const second = await screen.findByRole("article", { name: "Email: Engineering Weekly" });
    await userEvent.click(within(second).getByRole("button", { name: "Dismiss" }));
    expect(api.state.calls).toContain("dismissEmail ses-2");
  });
});
