import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createFakeApi, EXAMPLE_PREFERENCES, makeSettings, renderApp } from "../test/fake-api.tsx";
import { fromDraft, toDraft } from "./preferences-draft.ts";

describe("settings page", () => {
  it("shows spend, flags and config versions, and flips a switch through the API", async () => {
    const api = createFakeApi({ settings: makeSettings() });
    renderApp("/settings", api);
    expect(await screen.findByText(/\$0\.42 of \$5\.00/)).toBeInTheDocument();
    expect(screen.getByText("not pushed")).toBeInTheDocument();
    // Runner heartbeat and last discovery: neither has happened yet.
    expect(screen.getAllByText("none yet")).toHaveLength(2);

    const kill = screen.getByLabelText(/Submissions enabled/);
    expect(kill).not.toBeChecked();
    await userEvent.click(kill);
    expect(api.state.calls).toContain('patchFlags {"submissionsEnabled":true}');
    expect(await screen.findByLabelText(/Submissions enabled/)).toBeChecked();
  });

  it("saves edited preferences with the ETag and reports a conflict", async () => {
    const api = createFakeApi({});
    renderApp("/settings", api);
    const titles = await screen.findByLabelText("Title phrases");
    expect(titles).toHaveValue("software engineer");
    await userEvent.clear(titles);
    await userEvent.type(titles, "platform engineer{enter}staff engineer");
    await userEvent.click(screen.getByRole("button", { name: "Save preferences" }));

    expect(await screen.findByText("Saved.")).toBeInTheDocument();
    expect(api.state.calls).toContain('putPreferences "q1"');
    expect(api.state.preferences.preferences.roles.titles).toEqual([
      "platform engineer",
      "staff engineer",
    ]);

    // Someone else (ja config push) changed the file: the next save must not clobber it.
    api.state.preferences = { ...api.state.preferences, etag: '"elsewhere"' };
    await userEvent.click(screen.getByRole("button", { name: "Save preferences" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/changed elsewhere/);
  });

  it("refuses invalid input before calling the API", async () => {
    const api = createFakeApi({});
    renderApp("/settings", api);
    const score = await screen.findByLabelText("Minimum score to tailor");
    await userEvent.clear(score);
    await userEvent.type(score, "150");
    await userEvent.click(screen.getByRole("button", { name: "Save preferences" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/scoring\.minScoreToTailor/);
    expect(api.state.calls.some((c) => c.startsWith("putPreferences"))).toBe(false);
  });
});

describe("preferences draft", () => {
  it("round-trips the schema", () => {
    const parsed = fromDraft(toDraft(EXAMPLE_PREFERENCES));
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual(EXAMPLE_PREFERENCES);
  });

  it("treats an empty salary as no floor", () => {
    const parsed = fromDraft({ ...toDraft(EXAMPLE_PREFERENCES), minBaseSalary: " " });
    expect(parsed.success && parsed.data.compensation.minBaseSalary).toBeUndefined();
  });
});
