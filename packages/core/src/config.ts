import { YAMLParseError, parse, stringify } from "yaml";
import { z } from "zod";
import { CompanyList } from "./company.ts";
import { AnswerBank, Profile, SearchPreferences, type Answer } from "./profile.ts";
import { formatIssues } from "./validation.ts";

function parseYamlWith<S extends z.ZodType>(schema: S, text: string): z.infer<S> {
  return schema.parse(parse(text));
}

export const parseProfile = (text: string): Profile => parseYamlWith(Profile, text);
export const parseSearchPreferences = (text: string): SearchPreferences =>
  parseYamlWith(SearchPreferences, text);
export const parseAnswerBank = (text: string): AnswerBank => parseYamlWith(AnswerBank, text);
export const parseCompanyList = (text: string): CompanyList => parseYamlWith(CompanyList, text);

/** The YAML files that configure the agent, by their role. Paths live in the CLI and the store. */
export const ConfigFileKind = z.enum(["profile", "preferences", "answers", "companies"]);
export type ConfigFileKind = z.infer<typeof ConfigFileKind>;

export const configSchemas = {
  profile: Profile,
  preferences: SearchPreferences,
  answers: AnswerBank,
  companies: CompanyList,
} as const;

export type ConfigFile = {
  [K in ConfigFileKind]: z.infer<(typeof configSchemas)[K]>;
};

export type ConfigParseResult<K extends ConfigFileKind> =
  { ok: true; value: ConfigFile[K] } | { ok: false; issues: string[] };

/**
 * Parses one config file's YAML text without throwing. Failures come back as readable lines:
 * YAML syntax errors as "line L, col C: message", schema errors as "path: message".
 */
export function parseConfigFile<K extends ConfigFileKind>(
  kind: K,
  text: string,
): ConfigParseResult<K> {
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    if (error instanceof YAMLParseError) {
      const pos = error.linePos?.[0];
      const where = pos ? `line ${pos.line}, col ${pos.col}: ` : "";
      return { ok: false, issues: [`${where}${error.message.split("\n")[0] ?? "invalid YAML"}`] };
    }
    throw error;
  }
  const schema: z.ZodType = configSchemas[kind];
  const result = schema.safeParse(data);
  if (!result.success) return { ok: false, issues: formatIssues(result.error) };
  return { ok: true, value: result.data as ConfigFile[K] };
}

const ANSWERS_HEADER =
  "# Answer bank. New questions answered in the web app are appended here (in S3); `ja config pull` syncs this file.\n";

/** Renders the bank as YAML the schema parses back identically (the file's comments are not kept). */
export function renderAnswerBank(bank: AnswerBank): string {
  return ANSWERS_HEADER + stringify(bank, { lineWidth: 0 });
}

/**
 * The bank with one entry added or replaced (by id). Used when you answer an open question in
 * the web app, so the same question is never asked again (docs/documents.md#answer-bank).
 */
export function withAnswer(bank: AnswerBank, answer: Answer): AnswerBank {
  const others = bank.answers.filter((a) => a.id !== answer.id);
  return { ...bank, answers: [...others, answer] };
}
