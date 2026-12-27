import type { DiscoveryRunResult } from "@job-agent/core";

/** `.local/discovery/<timestamp>.json`, with a filesystem-safe timestamp. */
export function discoveryFileName(startedAt: string): string {
  return `${startedAt.replace(/[:.]/g, "-")}.json`;
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + " ".repeat(width - text.length);
}

/** A per-company table (counts and errors only, never job content) and a summary line. */
export function renderRunTable(run: DiscoveryRunResult): string {
  const rows: Record<"company" | "ats" | "jobs" | "skipped" | "ms" | "note", string>[] =
    run.companies.map((c) => ({
      company: c.companyName,
      ats: c.ats,
      jobs: c.ok ? String(c.jobCount) : "-",
      skipped: c.ok && c.skippedCount > 0 ? String(c.skippedCount) : "",
      ms: String(c.durationMs),
      note: c.error ? `${c.error.kind}: ${c.error.message}` : "",
    }));
  const w = {
    company: Math.max(7, ...rows.map((r) => r.company.length)),
    ats: 10,
    jobs: 5,
    skipped: 7,
    ms: 6,
  };
  const line = (r: (typeof rows)[number]) =>
    `${pad(r.company, w.company)}  ${pad(r.ats, w.ats)}  ${pad(r.jobs, w.jobs)}  ${pad(r.skipped, w.skipped)}  ${pad(r.ms, w.ms)}  ${r.note}`.trimEnd();
  const header = line({
    company: "company",
    ats: "ats",
    jobs: "jobs",
    skipped: "skipped",
    ms: "ms",
    note: "error",
  });
  const elapsedMs = Date.parse(run.finishedAt) - Date.parse(run.startedAt);
  const summary =
    `${run.totalJobs} jobs from ${run.companies.length - run.failedCompanies} of ${run.companies.length} companies` +
    ` in ${(elapsedMs / 1000).toFixed(1)}s` +
    (run.failedCompanies > 0 ? `; ${run.failedCompanies} failed` : "");
  return [header, ...rows.map(line), "", summary].join("\n");
}
