import { describe, expect, it } from "vitest";
import { makeJob, makePreferences } from "../__fixtures__/job.ts";
import { annualMax, salaryFloor } from "./salary.ts";

const prefs = makePreferences(); // floor USD 150,000
const comp = (over: Partial<NonNullable<ReturnType<typeof makeJob>["compensation"]>>) =>
  makeJob({
    compensation: { min: null, max: null, currency: "USD", interval: "year", raw: null, ...over },
  });

describe("annualMax", () => {
  it("annualises monthly and hourly ranges", () => {
    expect(
      annualMax({ min: null, max: 10000, currency: "USD", interval: "month", raw: null }),
    ).toBe(120000);
    expect(annualMax({ min: null, max: 50, currency: "USD", interval: "hour", raw: null })).toBe(
      104000,
    );
  });

  it("reads a large figure with no interval as yearly and a small one as unknown", () => {
    expect(annualMax({ min: null, max: 180000, currency: "USD", interval: null, raw: null })).toBe(
      180000,
    );
    expect(
      annualMax({ min: null, max: 80, currency: "USD", interval: null, raw: null }),
    ).toBeNull();
  });
});

describe("salary floor", () => {
  it("rejects when the top of the range is below the floor", () => {
    const result = salaryFloor(comp({ min: 100000, max: 140000 }), prefs);
    expect(result.passed).toBe(false);
    expect(result.reason).toBe("pay tops out at USD 140,000/yr, below your USD 150,000 floor");
  });

  it("passes when the range reaches the floor, even if it starts below it", () => {
    expect(salaryFloor(comp({ min: 120000, max: 150000 }), prefs).passed).toBe(true);
  });

  it("annualises before comparing", () => {
    expect(salaryFloor(comp({ max: 90, interval: "hour" }), prefs).passed).toBe(true); // 187k
    expect(salaryFloor(comp({ max: 60, interval: "hour" }), prefs).passed).toBe(false); // 125k
  });

  it("passes unknown pay: no compensation, no max, other currency, unknown currency", () => {
    expect(salaryFloor(makeJob({ compensation: null }), prefs).passed).toBe(true);
    expect(salaryFloor(comp({ min: 90000, max: null }), prefs).passed).toBe(true);
    expect(salaryFloor(comp({ max: 90000, currency: "CAD" }), prefs).passed).toBe(true);
    expect(salaryFloor(comp({ max: 90000, currency: null }), prefs).passed).toBe(true);
    expect(salaryFloor(comp({ max: 80, interval: null }), prefs).passed).toBe(true);
  });

  it("passes everything when no floor is configured", () => {
    const noFloor = makePreferences({ compensation: {} });
    expect(salaryFloor(comp({ max: 50000 }), noFloor).passed).toBe(true);
  });
});
