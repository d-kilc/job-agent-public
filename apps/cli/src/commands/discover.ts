import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { discoverAll } from "@job-agent/ats";
import { parseConfigFile, type Company } from "@job-agent/core";
import { defineCommand } from "citty";
import { repoFileReader, resolveRepoRoot } from "../fs.ts";
import { configFiles } from "./config-validate.ts";
import { discoveryFileName, renderRunTable } from "./discover-report.ts";

/** Picks the companies to poll: every enabled one, or the named board (even if disabled). */
export function selectCompanies(companies: Company[], token: string | undefined): Company[] {
  if (token === undefined) return companies.filter((c) => c.enabled);
  const wanted = token.toLowerCase();
  return companies
    .filter((c) => c.token.toLowerCase() === wanted || c.name.toLowerCase() === wanted)
    .map((c) => ({ ...c, enabled: true }));
}

export const discover = defineCommand({
  meta: {
    name: "discover",
    description: "Fetch every target board and write the normalised postings to .local/discovery/",
  },
  args: {
    company: { type: "string", description: "Only this company (board token or name)" },
    json: { type: "boolean", description: "Print the run and jobs as JSON instead of a table" },
    root: { type: "string", description: "Repository root (default: found from cwd or $JA_ROOT)" },
  },
  async run({ args }) {
    const root = resolveRepoRoot(args.root);
    const text = await repoFileReader(root)(configFiles.companies.path);
    if (text === null) throw new Error(`${configFiles.companies.path} is missing`);
    const parsed = parseConfigFile("companies", text);
    if (!parsed.ok)
      throw new Error(`${configFiles.companies.path}:\n  ${parsed.issues.join("\n  ")}`);
    const companies = selectCompanies(parsed.value.companies, args.company);
    if (companies.length === 0) {
      throw new Error(
        args.company === undefined
          ? "no enabled companies in companies.yaml"
          : `no company with token or name "${args.company}" in companies.yaml`,
      );
    }

    const result = await discoverAll(companies, { fetch, now: () => new Date() });
    const dir = join(root, ".local", "discovery");
    await mkdir(dir, { recursive: true });
    const file = join(dir, discoveryFileName(result.run.startedAt));
    await writeFile(file, JSON.stringify(result, null, 2));

    if (args.json) {
      console.log(JSON.stringify(result));
    } else {
      console.log(renderRunTable(result.run));
      console.log(`wrote ${file}`);
    }
    if (result.run.failedCompanies > 0) process.exitCode = 1;
  },
});
