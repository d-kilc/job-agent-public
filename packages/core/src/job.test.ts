import { describe, expect, it } from "vitest";
import { JobId, makeJobId, splitJobId } from "./job.ts";

describe("job ids", () => {
  it("builds ats:token:externalId with a lowercased token", () => {
    expect(makeJobId("greenhouse", "Acme", "4012345")).toBe("greenhouse:acme:4012345");
  });

  it("accepts Lever and Ashby uuids", () => {
    const uuid = "8fb1615c-34bf-47c4-a1d1-b7b2f836bbd3";
    expect(JobId.safeParse(`lever:acme:${uuid}`).success).toBe(true);
    expect(JobId.safeParse(`ashby:acme:${uuid}`).success).toBe(true);
  });

  it.each(["workday:acme:1", "greenhouse:acme", "greenhouse:ac:me:1", "greenhouse:acme:4 5"])(
    "rejects %s",
    (id) => {
      expect(JobId.safeParse(id).success).toBe(false);
    },
  );
});

describe("splitJobId", () => {
  it("returns the ats, board token and external id", () => {
    expect(splitJobId("greenhouse:acme:4012345")).toEqual({
      ats: "greenhouse",
      companyToken: "acme",
      externalId: "4012345",
    });
    expect(splitJobId("ashby:acme:7f3c-uuid")).toEqual({
      ats: "ashby",
      companyToken: "acme",
      externalId: "7f3c-uuid",
    });
  });

  it("refuses a malformed id", () => {
    expect(() => splitJobId("workday:acme:1")).toThrow();
    expect(() => splitJobId("acme")).toThrow();
  });
});
