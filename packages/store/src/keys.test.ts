import { describe, expect, it } from "vitest";
import { applicationGsiSk, companyGsiPk, configKey, keys, postingKey, ttlFor } from "./keys.ts";

describe("keys", () => {
  it("follows the single-table design", () => {
    expect(keys.job("greenhouse:acme:1")).toEqual({ pk: "JOB#greenhouse:acme:1", sk: "JOB" });
    expect(keys.application("greenhouse:acme:1")).toEqual({
      pk: "JOB#greenhouse:acme:1",
      sk: "APP",
    });
    expect(keys.run("2026-12-15", "2026-12-15T06:00:00Z")).toEqual({
      pk: "RUN#2026-12-15",
      sk: "2026-12-15T06:00:00Z",
    });
    expect(keys.counter("2026-12-15", "LLM_COST")).toEqual({
      pk: "COUNTER#2026-12-15",
      sk: "LLM_COST",
    });
    expect(companyGsiPk("lever", "Acme")).toBe("COMPANY#lever:acme");
    expect(applicationGsiSk("2026-12-15T06:00:00Z", "greenhouse:acme:1")).toBe(
      "2026-12-15T06:00:00Z#greenhouse:acme:1",
    );
  });

  it("uses path segments for S3 keys because job ids contain colons", () => {
    expect(postingKey({ ats: "greenhouse", companyToken: "Acme", externalId: "42" })).toBe(
      "jobs/greenhouse/acme/42/posting.json",
    );
    expect(configKey("preferences")).toBe("config/preferences.yaml");
  });

  it("expires short-lived items after 90 days", () => {
    const at = new Date("2026-12-15T00:00:00Z");
    expect(ttlFor(at)).toBe(Math.floor(at.getTime() / 1000) + 90 * 86400);
  });
});
