import { describe, expect, it } from "vitest";
import { extractNumbers, unsupportedNumbers } from "./numbers.ts";

describe("extractNumbers", () => {
  it("normalises percentages, money, multipliers and thousands separators", () => {
    expect(
      extractNumbers("Cut p99 latency from 900ms to 120ms (an 87% drop, 7.5x faster)"),
    ).toEqual(["99", "900", "120", "87%", "7.5x"]);
    expect(extractNumbers("Saved $1.2M a year and 40 percent of spend; 1,200 stars")).toEqual([
      "1.2m",
      "40%",
      "1200",
    ]);
    expect(extractNumbers("about 3 million users, ~2 billion events, 10k rows")).toEqual([
      "3m",
      "2b",
      "10k",
    ]);
  });

  it("turns number words into digits", () => {
    expect(extractNumbers("Mentored four engineers over six years")).toEqual(["4", "6"]);
  });

  it("reads digits glued to identifiers, so they must match the source too", () => {
    expect(extractNumbers("ES2024 and base64")).toEqual(["2024", "64"]);
    expect(extractNumbers("p99 at 900ms")).toEqual(["99", "900"]);
  });
});

describe("unsupportedNumbers", () => {
  const source = "Led the rewrite of the ledger, cutting p99 write latency from 900ms to 120ms.";

  it("accepts numbers the sources contain, in any notation", () => {
    expect(unsupportedNumbers("Cut p99 latency from 900 ms to 120 ms", [source])).toEqual([]);
    expect(unsupportedNumbers("Saved forty percent", ["Saved 40% of spend"])).toEqual([]);
    expect(unsupportedNumbers("$1.2M in savings", ["1.2 million dollars saved"])).toEqual([]);
  });

  it("reports numbers the sources don't contain", () => {
    expect(unsupportedNumbers("Cut latency by 87% and saved $2M", [source])).toEqual(["87%", "2m"]);
  });
});
