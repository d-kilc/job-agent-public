import { describe, expect, it } from "vitest";
import { contentHash, type ContentHashInput } from "./hash.ts";

const compensation = { min: 1, max: 2, currency: "USD", interval: "year", raw: "$1 - $2" } as const;
const base: ContentHashInput = {
  title: "Engineer",
  locations: ["Chicago, IL", "Remote - US"],
  workplaceType: "remote",
  employmentType: "full_time",
  compensation,
  descriptionText: "Do things.",
};

describe("contentHash", () => {
  it("is stable across runs and location order, and ignores the raw pay text", () => {
    const a = contentHash(base);
    expect(a).toBe(contentHash({ ...base, locations: ["Remote - US", "Chicago, IL"] }));
    expect(a).toBe(
      contentHash({ ...base, compensation: { ...compensation, raw: "different text" } }),
    );
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when a scoring-relevant field changes", () => {
    const a = contentHash(base);
    expect(contentHash({ ...base, title: "Senior Engineer" })).not.toBe(a);
    expect(contentHash({ ...base, descriptionText: "Do other things." })).not.toBe(a);
    expect(contentHash({ ...base, compensation: null })).not.toBe(a);
    expect(contentHash({ ...base, workplaceType: "hybrid" })).not.toBe(a);
  });
});
