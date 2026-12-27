import { describe, expect, it } from "vitest";
import { parseLedger, spentOnDay } from "./ledger.ts";

const entry = (at: string, costUsd: number) =>
  JSON.stringify({
    at,
    command: "evaluate",
    model: "claude-opus-5-5",
    calls: 3,
    usage: {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      costUsd,
    },
  });

describe("ledger", () => {
  it("parses valid lines and skips malformed ones", () => {
    const text = [entry("2026-12-15T01:00:00Z", 0.5), "not json", '{"at":"x"}', ""].join("\n");
    expect(parseLedger(text)).toHaveLength(1);
  });

  it("sums only the UTC day of `now`", () => {
    const entries = parseLedger(
      [
        entry("2026-12-15T00:30:00Z", 0.5),
        entry("2026-12-15T23:59:59Z", 1.25),
        entry("2026-12-14T23:59:59Z", 4),
        entry("2026-12-16T00:00:00Z", 4),
      ].join("\n"),
    );
    expect(spentOnDay(entries, new Date("2026-12-15T12:00:00Z"))).toBeCloseTo(1.75, 9);
    expect(spentOnDay(entries, new Date("2026-12-17T12:00:00Z"))).toBe(0);
  });
});
