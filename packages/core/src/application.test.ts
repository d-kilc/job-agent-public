import { describe, expect, it } from "vitest";
import {
  Application,
  ApplicationStatus,
  InvalidTransitionError,
  TERMINAL_STATUSES,
  allowedTransitions,
  canTransition,
  transition,
} from "./application.ts";

const at = "2026-12-15T12:00:00Z";
const base = { status: "ready_for_review" as const, history: [], updatedAt: at };

describe("application state machine", () => {
  it("applies an allowed transition and records it in history", () => {
    const next = transition(base, "approved", { at, actor: "user", reason: "looks good" });
    expect(next.status).toBe("approved");
    expect(next.history).toEqual([
      { from: "ready_for_review", to: "approved", at, actor: "user", reason: "looks good" },
    ]);
  });

  it("rejects a transition that is not in the table", () => {
    expect(() => transition(base, "submitted", { at, actor: "runner" })).toThrow(
      InvalidTransitionError,
    );
  });

  it("only reaches submitting from approved", () => {
    const sources = ApplicationStatus.options.filter((from) => canTransition(from, "submitting"));
    expect(sources).toEqual(["approved"]);
  });

  it("never lets the auto policy skip review: approved is only reachable from review or retry", () => {
    const sources = ApplicationStatus.options.filter((from) => canTransition(from, "approved"));
    expect(sources.sort()).toEqual(["needs_attention", "ready_for_review"]);
  });

  it("lets a manual submission be recorded from approved (assisted mode, D-027) but never from review", () => {
    expect(canTransition("approved", "submitted")).toBe(true);
    expect(canTransition("ready_for_review", "submitted")).toBe(false);
  });

  it("sends a scoring failure to a human, never back round the scoring loop", () => {
    expect(canTransition("discovered", "needs_attention")).toBe(true);
    expect(canTransition("needs_attention", "discovered")).toBe(false);
    expect(canTransition("needs_attention", "scored")).toBe(false);
  });

  it("makes every status reachable from discovered", () => {
    const reached = new Set<ApplicationStatus>(["discovered"]);
    const queue: ApplicationStatus[] = ["discovered"];
    for (let current = queue.shift(); current; current = queue.shift()) {
      for (const next of allowedTransitions(current)) {
        if (!reached.has(next)) {
          reached.add(next);
          queue.push(next);
        }
      }
    }
    expect([...reached].sort()).toEqual([...ApplicationStatus.options].sort());
  });

  it("treats skipped, closed, rejected and withdrawn as terminal", () => {
    expect([...TERMINAL_STATUSES].sort()).toEqual(["closed", "rejected", "skipped", "withdrawn"]);
  });
});

describe("Application document fields", () => {
  it("defaults the M6 fields for items written before revisions existed", () => {
    const parsed = Application.parse({
      jobId: "greenhouse:acme:1",
      status: "discovered",
      history: [],
      filterReasons: [],
      fit: null,
      createdAt: "2026-12-10T00:00:00Z",
      updatedAt: "2026-12-10T00:00:00Z",
    });
    expect(parsed).toMatchObject({
      revisions: 0,
      approvedRevision: null,
      feedback: null,
      openQuestionIds: [],
      lease: null,
    });
  });
});
