import { describe, expect, it } from "vitest";
import guide from "../../../docs/user-guide.md?raw";
import roadmap from "../../../docs/roadmap.md?raw";
import { STATUS_LABEL } from "./components/format.ts";
import { NAV_ITEMS } from "./nav.ts";
import { ATTENTION_TITLES } from "./pages/attention.ts";

/**
 * docs/user-guide.md is the owner's first stop, so it has to keep up with the app. When one of
 * these fails, update the guide: don't loosen the test.
 */

const HINT = "is missing from docs/user-guide.md: explain it there in plain language";
const DOCS = Object.keys(import.meta.glob("../../../docs/*.md")).map((path) =>
  path.replace("../../../docs/", ""),
);

/** The text of one `##` section, up to the next one. */
function section(title: string): string {
  const start = guide.indexOf(`\n## ${title}\n`);
  if (start === -1) throw new Error(`docs/user-guide.md has no "${title}" section`);
  const end = guide.indexOf("\n## ", start + 1);
  return guide.slice(start, end === -1 ? undefined : end);
}

/** The first cell of every table row, without emphasis. */
function firstCells(text: string): string[] {
  return [...text.matchAll(/^\| *([^|]+?) *\|/gm)].map((m) => (m[1] ?? "").replaceAll("**", ""));
}

/** GitHub's anchor for a heading. */
function anchor(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s/g, "-");
}

describe("the user guide", () => {
  const headings = [...guide.matchAll(/^#{2,3} (.+)$/gm)].map((m) => m[1] ?? "");
  const anchors = headings.map(anchor);

  it("describes every page in the navigation", () => {
    const pages = firstCells(section("The pages"));
    for (const { label } of NAV_ITEMS)
      expect(pages, `The page "${label}" ${HINT}`).toContain(label);
  });

  it("explains every status", () => {
    const statuses = firstCells(section("What each status means"));
    for (const label of Object.values(STATUS_LABEL)) {
      expect(statuses, `The status "${label}" ${HINT}`).toContain(label);
    }
  });

  it("explains every reason an application can be held", () => {
    const reasons = firstCells(section("Reviewing an application"));
    for (const title of ATTENTION_TITLES) {
      expect(reasons, `The reason "${title}" ${HINT}`).toContain(title);
    }
  });

  it("lists every milestone the roadmap doesn't mark as done", () => {
    const next = section("What's next on the roadmap");
    const open = roadmap
      .split(/^## /m)
      .filter((part) => /^M\d+:/.test(part) && !/^.*✅/.test(part))
      .map((part) => part.slice(0, part.indexOf(":")));
    expect(open.length).toBeGreaterThan(0);
    for (const id of open)
      expect(next, `Milestone ${id} ${HINT}`).toMatch(new RegExp(`\\b${id}\\b`));
  });

  it("has a table of contents that covers every section, and no broken links", () => {
    const contents = section("Contents");
    for (const [index, id] of anchors.entries()) {
      if (id === "contents") continue;
      expect(contents, `"${headings[index] ?? ""}" is not in the contents`).toContain(`(#${id})`);
    }
    for (const [, target = ""] of guide.matchAll(/\]\(([^)]+)\)/g)) {
      if (target.startsWith("#")) expect(anchors, target).toContain(target.slice(1));
      else if (!target.startsWith("http")) expect(DOCS, target).toContain(target.split("#")[0]);
    }
  });
});
