import { describe, expect, it } from "vitest";
import { z } from "zod";
import { formatIssuePath, formatIssues } from "./validation.ts";

describe("formatIssuePath", () => {
  it("joins keys with dots and renders indices in brackets", () => {
    expect(formatIssuePath(["companies", 2, "token"])).toBe("companies[2].token");
    expect(formatIssuePath(["basics", "links", 0, "url"])).toBe("basics.links[0].url");
    expect(formatIssuePath([])).toBe("");
  });
});

describe("formatIssues", () => {
  it("gives one 'path: message' line per issue", () => {
    const schema = z.object({
      version: z.literal(1),
      items: z.array(z.object({ id: z.string().min(1) })),
    });
    const result = schema.safeParse({ version: 2, items: [{ id: "" }, {}] });
    if (result.success) throw new Error("expected failure");
    expect(formatIssues(result.error)).toEqual([
      "version: Invalid input: expected 1",
      "items[0].id: Too small: expected string to have >=1 characters",
      "items[1].id: Invalid input: expected string, received undefined",
    ]);
  });

  it("omits the path for root-level issues", () => {
    const result = z.number().safeParse("x");
    if (result.success) throw new Error("expected failure");
    expect(formatIssues(result.error)).toEqual(["Invalid input: expected number, received string"]);
  });
});
