import { ConfigFileKind, parseConfigFile, type ConfigFile } from "@job-agent/core";

/** Where each config file lives, relative to the repo root, and the template to copy when it's missing. */
export const configFiles: Record<ConfigFileKind, { path: string; example?: string }> = {
  profile: { path: "profile/profile.yaml", example: "profile/profile.example.yaml" },
  preferences: { path: "profile/preferences.yaml", example: "profile/preferences.example.yaml" },
  answers: { path: "profile/answers.yaml", example: "profile/answers.example.yaml" },
  companies: { path: "config/companies.yaml" },
};

export interface FileReport {
  kind: ConfigFileKind;
  path: string;
  status: "ok" | "invalid" | "missing";
  /** Human-readable problems: "path: message" lines, a YAML position, or a hint for a missing file. */
  issues: string[];
  /** Counts only (never values), shown next to a valid file. */
  summary?: string;
}

export interface ValidateReport {
  ok: boolean;
  files: FileReport[];
}

export interface ValidateDeps {
  /** Reads a repo-relative path, or returns null when the file doesn't exist. */
  readFile: (relativePath: string) => Promise<string | null>;
}

const summaries: { [K in ConfigFileKind]: (value: ConfigFile[K]) => string } = {
  profile: (p) => {
    const bullets = p.experience.reduce((n, role) => n + role.bullets.length, 0);
    return `${p.experience.length} roles, ${bullets} bullets, ${p.projects.length} projects`;
  },
  preferences: (p) => `${p.roles.titles.length} title phrases, remote: ${p.locations.remote}`,
  answers: (a) => `${a.answers.length} answers`,
  companies: (c) => {
    const enabled = c.companies.filter((company) => company.enabled).length;
    return `${c.companies.length} companies, ${enabled} enabled`;
  },
};

function summarize<K extends ConfigFileKind>(kind: K, value: ConfigFile[K]): string {
  return summaries[kind](value);
}

async function validateOne(kind: ConfigFileKind, deps: ValidateDeps): Promise<FileReport> {
  const { path, example } = configFiles[kind];
  const text = await deps.readFile(path);
  if (text === null) {
    const hint =
      example === undefined
        ? "missing"
        : `missing: cp ${example} ${path}, then edit it` +
          (kind === "profile" ? " (or run the import-profile skill)" : "");
    return { kind, path, status: "missing", issues: [hint] };
  }
  const result = parseConfigFile(kind, text);
  if (!result.ok) return { kind, path, status: "invalid", issues: result.issues };
  return { kind, path, status: "ok", issues: [], summary: summarize(kind, result.value) };
}

/** Validates every config file against its schema. Pure apart from the injected reader. */
export async function validateConfig(deps: ValidateDeps): Promise<ValidateReport> {
  const files = await Promise.all(ConfigFileKind.options.map((kind) => validateOne(kind, deps)));
  return { ok: files.every((file) => file.status === "ok"), files };
}

const marks = { ok: "✓", invalid: "✗", missing: "–" } as const;

/** Renders the report for the terminal, one block per file and a closing summary line. */
export function renderReport(report: ValidateReport): string {
  const lines: string[] = [];
  for (const file of report.files) {
    const summary = file.summary === undefined ? "" : `  (${file.summary})`;
    lines.push(`${marks[file.status]} ${file.path}${summary}`);
    for (const issue of file.issues) lines.push(`    ${issue}`);
  }
  const failing = report.files.filter((file) => file.status !== "ok").length;
  lines.push("");
  lines.push(
    failing === 0
      ? `All ${report.files.length} config files are valid.`
      : `${failing} of ${report.files.length} config files need attention.`,
  );
  return lines.join("\n");
}
