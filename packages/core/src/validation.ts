import type { z } from "zod";

/** Renders a zod issue path as a dotted path with array indices, e.g. "companies[2].token". */
export function formatIssuePath(path: PropertyKey[]): string {
  let out = "";
  for (const segment of path) {
    if (typeof segment === "number") out += `[${segment}]`;
    else out += out === "" ? String(segment) : `.${String(segment)}`;
  }
  return out;
}

/**
 * One readable line per zod issue: "<path>: <message>", or just the message for root-level issues.
 * Used by the CLI and the API so validation errors look the same everywhere.
 */
export function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = formatIssuePath(issue.path);
    return path === "" ? issue.message : `${path}: ${issue.message}`;
  });
}
