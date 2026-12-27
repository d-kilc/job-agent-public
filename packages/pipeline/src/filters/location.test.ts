import { describe, expect, it } from "vitest";
import { makeJob, makePreferences } from "../__fixtures__/job.ts";
import { descriptionSaysRemote, isRegionOnly, location, regionsMentioned } from "./location.ts";

const prefs = makePreferences(); // remote: preferred, regions [US], cities Denver / New York

describe("regionsMentioned", () => {
  it("recognises region words and US states, and nothing else", () => {
    expect([...regionsMentioned("Remote - US")]).toEqual(["US"]);
    expect([...regionsMentioned("Remote (United States)")]).toEqual(["US"]);
    expect([...regionsMentioned("Remote - Illinois")]).toEqual(["US"]);
    expect([...regionsMentioned("Remote, Europe")]).toEqual(["EU"]);
    expect([...regionsMentioned("Remote - North America")].sort()).toEqual(["CA", "US"]);
    expect(regionsMentioned("Remote").size).toBe(0);
    expect(regionsMentioned("Mountain View (HQ)").size).toBe(0);
  });

  it("reads a US state code after the city", () => {
    expect([...regionsMentioned("Denver, CO")]).toEqual(["US"]);
    expect([...regionsMentioned("Dublin, CA")]).toEqual(["US"]);
    expect([...regionsMentioned("Austin, TX, US")]).toEqual(["US"]);
    expect(regionsMentioned("Toronto, ON, CA").has("US")).toBe(false);
  });

  it.each([
    ["Remote - France", "EU"],
    ["Madrid, Spain", "EU"],
    ["Dublin", "EU"],
    ["Sydney", "AU"],
    ["Melbourne", "AU"],
    ["Bogotá, Colombia", "LATAM"],
    ["São Paulo", "LATAM"],
    ["Toronto", "CA"],
    ["London", "UK"],
    ["Bengaluru", "IN"],
    ["Tel Aviv", "MEA"],
    ["Singapore", "APAC"],
  ])("places %s in %s", (text, region) => {
    expect([...regionsMentioned(text)]).toEqual([region]);
  });
});

describe("isRegionOnly", () => {
  it.each([
    "United States",
    "Remote - US",
    "USA",
    "California",
    "Remote (US, Eastern time zones)",
    "Canada",
    "EMEA",
    "Remote - France",
    "Colombia",
  ])("treats %s as a region, not a place", (text) => {
    expect(isRegionOnly(text)).toBe(true);
  });
  it.each([
    "San Francisco, CA",
    "Costa Mesa, California, United States",
    "Bengaluru, India",
    "Mountain View (HQ)",
    "New York City",
  ])("treats %s as a specific place", (text) => {
    expect(isRegionOnly(text)).toBe(false);
  });
});

describe("descriptionSaysRemote", () => {
  it("accepts only clear statements", () => {
    expect(descriptionSaysRemote("This role is fully remote within the US.")).toBe(true);
    expect(descriptionSaysRemote("We are a remote-first company.")).toBe(true);
    expect(descriptionSaysRemote("This is a remote position.")).toBe(true);
    expect(descriptionSaysRemote("You will collaborate with remote teams across offices.")).toBe(
      false,
    );
    expect(descriptionSaysRemote("Experience with remote debugging tools.")).toBe(false);
  });
});

describe("location", () => {
  it("passes a remote role in an allowed region", () => {
    expect(location(makeJob({ locations: ["Remote - US"] }), prefs).passed).toBe(true);
    expect(location(makeJob({ locations: ["Remote (Illinois)"] }), prefs).passed).toBe(true);
  });

  it("passes a remote role with no stated region (unknown passes)", () => {
    expect(location(makeJob({ locations: ["Remote"] }), prefs).passed).toBe(true);
  });

  it("fails a remote role limited to another region", () => {
    const result = location(makeJob({ locations: ["Remote - Europe"] }), prefs);
    expect(result.passed).toBe(false);
    expect(result.reason).toBe('remote role limited to "Remote - Europe", outside US');
  });

  // From the scoring eval (2026-12-16): postings a US-only search should never have scored.
  it.each([
    [{ locations: ["Remote - France"], workplaceType: "remote" as const }],
    [{ locations: ["Dublin"], workplaceType: "remote" as const }],
    [{ locations: ["Sydney", "Melbourne"], workplaceType: "remote" as const }],
    [{ locations: ["Bogotá, Colombia"], workplaceType: "remote" as const }],
    [
      {
        locations: ["Madrid, Spain"],
        workplaceType: "unknown" as const,
        descriptionText: "This is a remote position.",
      },
    ],
  ])("fails a remote role placed abroad: %j", (overrides) => {
    expect(location(makeJob(overrides), prefs).passed).toBe(false);
  });

  it("passes a bare Remote listed next to a foreign office (the region is not limited)", () => {
    expect(
      location(makeJob({ locations: ["Remote", "Toronto"], workplaceType: "remote" }), prefs)
        .passed,
    ).toBe(true);
    expect(
      location(makeJob({ locations: ["Remote - Mexico"], workplaceType: "remote" }), prefs).passed,
    ).toBe(false);
  });

  it("still passes US places that share a name with a foreign city, and mixed US/abroad lists", () => {
    expect(
      location(makeJob({ locations: ["Dublin, CA"], workplaceType: "remote" }), prefs).passed,
    ).toBe(true);
    expect(
      location(
        makeJob({ locations: ["Remote Canada", "Remote US"], workplaceType: "remote" }),
        prefs,
      ).passed,
    ).toBe(true);
    expect(
      location(makeJob({ locations: ["London", "Remote - US"], workplaceType: "remote" }), prefs)
        .passed,
    ).toBe(true);
  });

  it("passes a remote role that names several regions when one is allowed", () => {
    expect(location(makeJob({ locations: ["Remote - Europe", "Remote - US"] }), prefs).passed).toBe(
      true,
    );
  });

  it("passes any region when remoteRegions is empty", () => {
    const anywhere = makePreferences({ locations: { remote: "preferred", remoteRegions: [] } });
    expect(location(makeJob({ locations: ["Remote - Europe"] }), anywhere).passed).toBe(true);
  });

  it("matches a hybrid or on-site role against the city, ignoring the state", () => {
    expect(
      location(makeJob({ workplaceType: "hybrid", locations: ["Denver, Colorado"] }), prefs).passed,
    ).toBe(true);
    expect(
      location(makeJob({ workplaceType: "onsite", locations: ["New York"] }), prefs).passed,
    ).toBe(true);
  });

  it("fails a hybrid or on-site role elsewhere, naming the place", () => {
    const result = location(
      makeJob({ workplaceType: "onsite", locations: ["San Francisco, CA"] }),
      prefs,
    );
    expect(result.passed).toBe(false);
    expect(result.reason).toBe(
      'onsite role in "San Francisco, CA", not in your cities (Denver, CO, New York, NY)',
    );
  });

  describe("unknown workplace type", () => {
    const unknown = (locations: string[], descriptionText = "Build things.") =>
      makeJob({ workplaceType: "unknown", locations, descriptionText });

    it("passes with no location, a region you accept, or one of your cities", () => {
      expect(location(unknown([]), prefs).passed).toBe(true);
      expect(location(unknown(["United States"]), prefs).passed).toBe(true);
      expect(location(unknown(["Denver, CO"]), prefs).passed).toBe(true);
    });

    it("fails a specific place elsewhere when nothing says remote", () => {
      const result = location(unknown(["San Francisco, CA"]), prefs);
      expect(result.passed).toBe(false);
      expect(result.reason).toBe(
        'location "San Francisco, CA" is not one of your cities and the posting doesn\'t say remote',
      );
      expect(location(unknown(["Bengaluru, India"]), prefs).passed).toBe(false);
      expect(location(unknown(["Canada"]), prefs).passed).toBe(false); // region, but not yours
    });

    it("treats a clear remote statement in the description as remote", () => {
      expect(
        location(unknown(["San Francisco, CA"], "This role is fully remote within the US."), prefs)
          .passed,
      ).toBe(true);
      // Remote, but placed in Portugal (EU): outside a US-only search (D-033).
      expect(
        location(unknown(["Lisbon, Portugal"], "This is a remote position."), prefs).passed,
      ).toBe(false);
      // A place no list knows is still "region unknown" and passes: scoring judges.
      expect(
        location(unknown(["Springfield Office"], "This is a remote position."), prefs).passed,
      ).toBe(true);
    });
  });

  it("passes hybrid roles with no stated location (nothing to judge)", () => {
    expect(location(makeJob({ workplaceType: "hybrid", locations: [] }), prefs).passed).toBe(true);
  });

  it("treats a location string that says remote as a remote option", () => {
    expect(
      location(
        makeJob({ workplaceType: "hybrid", locations: ["Austin, TX", "Remote - US"] }),
        prefs,
      ).passed,
    ).toBe(true);
  });

  it("with remote: only, rejects hybrid and on-site roles even in a listed city", () => {
    const only = makePreferences({
      locations: { remote: "only", remoteRegions: ["US"], cities: ["Denver, CO"] },
    });
    const result = location(makeJob({ workplaceType: "hybrid", locations: ["Denver, CO"] }), only);
    expect(result.passed).toBe(false);
    expect(result.reason).toBe("hybrid role in Denver, CO; you want remote only");
    expect(
      location(makeJob({ workplaceType: "unknown", locations: ["Denver, CO"] }), only).passed,
    ).toBe(true);
  });

  it("with remote: no, rejects remote roles and keeps city matches", () => {
    const office = makePreferences({ locations: { remote: "no", cities: ["Denver, CO"] } });
    expect(location(makeJob({ locations: ["Remote - US"] }), office).reason).toBe(
      "remote role, but your preferences exclude remote work",
    );
    expect(
      location(makeJob({ workplaceType: "hybrid", locations: ["Denver, CO"] }), office).passed,
    ).toBe(true);
  });
});
