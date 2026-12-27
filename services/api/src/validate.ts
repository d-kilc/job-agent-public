import { JobId, formatIssues } from "@job-agent/core";
import type { Context } from "hono";
import type { z } from "zod";
import { badRequest } from "./errors.ts";

/** Parses with a schema or answers 400 with every issue on one line. */
export function parseWith<S extends z.ZodType>(
  schema: S,
  input: unknown,
  what: string,
): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success)
    throw badRequest(`invalid ${what}: ${formatIssues(result.error).join("; ")}`);
  return result.data;
}

export async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw badRequest("body must be JSON");
  }
}

export function jobIdParam(c: Context): JobId {
  return parseWith(JobId, c.req.param("jobId"), "job id");
}
