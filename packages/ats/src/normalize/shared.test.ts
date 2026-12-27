import { describe, expect, it } from "vitest";
import {
  inferWorkplaceType,
  mapEmploymentType,
  nonEmpty,
  parseCompensationText,
  splitLocations,
  structuredCompensation,
  toIsoDateTime,
} from "./shared.ts";

describe("splitLocations", () => {
  it("splits on pipes and semicolons, trims and de-duplicates case-insensitively", () => {
    expect(
      splitLocations("San Francisco, CA | Seattle, WA", "san francisco, ca", null, ""),
    ).toEqual(["San Francisco, CA", "Seattle, WA"]);
  });

  it("keeps a comma-separated string as one location (Lever style)", () => {
    expect(splitLocations("NYC, SF, Remote")).toEqual(["NYC, SF, Remote"]);
  });

  it("gives an empty list when nothing is known", () => {
    expect(splitLocations(undefined, null, "  ")).toEqual([]);
  });
});

describe("inferWorkplaceType", () => {
  it.each([
    [["Remote - US"], "remote"],
    [["Hybrid (Chicago)", "Remote"], "hybrid"],
    [["Chicago, IL", "Software Engineer (Remote)"], "remote"],
    [["New York", "On-site"], "onsite"],
    [["Chicago, IL"], "unknown"],
    [[null, undefined], "unknown"],
  ] as const)("%j → %s", (texts, expected) => {
    expect(inferWorkplaceType(...texts)).toBe(expected);
  });
});

describe("mapEmploymentType", () => {
  it.each([
    ["Full-time", "full_time"],
    ["FullTime", "full_time"],
    ["Part time", "part_time"],
    ["Contract", "contract"],
    ["Intern", "internship"],
    ["Temporary", "temporary"],
    ["", "unknown"],
    [null, "unknown"],
    ["Fellowship", "unknown"],
  ])("%s → %s", (raw, expected) => {
    expect(mapEmploymentType(raw)).toBe(expected);
  });
});

describe("parseCompensationText", () => {
  it("parses a yearly USD range with commas", () => {
    expect(parseCompensationText("Base pay: $149,600 – $187,000 annually.")).toEqual({
      min: 149_600,
      max: 187_000,
      currency: "USD",
      interval: "year",
      raw: "$149,600 – $187,000",
    });
  });

  it("parses K shorthand and em dashes", () => {
    expect(parseCompensationText("Range: $120K—$150K USD")).toMatchObject({
      min: 120_000,
      max: 150_000,
      currency: "USD",
      interval: "year",
    });
  });

  it("detects hourly ranges and other currencies", () => {
    expect(parseCompensationText("£45 - £60 per hour")).toMatchObject({
      min: 45,
      max: 60,
      currency: "GBP",
      interval: "hour",
    });
    expect(parseCompensationText("C$90,000 to C$110,000")).toMatchObject({ currency: "CAD" });
  });

  it("returns null when there is no clean range", () => {
    expect(
      parseCompensationText("A $1,000 USD annual stipend and a $550 USD one-time bonus"),
    ).toBeNull();
    expect(parseCompensationText("$5 - $3")).toBeNull();
    expect(parseCompensationText("$10 - $20 per year")).toBeNull();
    expect(parseCompensationText(null)).toBeNull();
  });
});

describe("structuredCompensation", () => {
  it("builds from ATS numbers and upper-cases the currency", () => {
    expect(
      structuredCompensation({ min: 1, max: 2, currency: "usd", interval: "year", raw: "r" }),
    ).toEqual({ min: 1, max: 2, currency: "USD", interval: "year", raw: "r" });
  });

  it("returns null when neither end is known and drops bad currencies", () => {
    expect(
      structuredCompensation({ min: null, max: null, currency: "USD", interval: "year" }),
    ).toBeNull();
    expect(
      structuredCompensation({ min: 5, max: null, currency: "dollars", interval: null }),
    ).toEqual({
      min: 5,
      max: null,
      currency: null,
      interval: null,
      raw: null,
    });
  });
});

describe("toIsoDateTime and nonEmpty", () => {
  it("normalises offsets and epoch milliseconds, rejecting garbage", () => {
    expect(toIsoDateTime("2026-09-04T11:12:29-04:00")).toBe("2026-09-04T15:12:29.000Z");
    expect(toIsoDateTime(1777643755612)).toBe("2026-05-01T13:55:55.612Z");
    expect(toIsoDateTime("soon")).toBeNull();
    expect(toIsoDateTime(null)).toBeNull();
  });

  it("nonEmpty trims and nulls blanks", () => {
    expect(nonEmpty("  Sales ")).toBe("Sales");
    expect(nonEmpty("  ")).toBeNull();
    expect(nonEmpty(undefined)).toBeNull();
  });
});
