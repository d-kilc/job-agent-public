import { parseConfigFile, type ConfigFile, type ConfigFileKind } from "@job-agent/core";
import { configFiles } from "./commands/config-validate.ts";
import { repoFileReader } from "./fs.ts";

/** Reads and validates one config file, or throws a message that says what to fix. */
export async function loadConfig<K extends ConfigFileKind>(
  root: string,
  kind: K,
): Promise<ConfigFile[K]> {
  const { path, example } = configFiles[kind];
  const text = await repoFileReader(root)(path);
  if (text === null) {
    const hint = example === undefined ? "" : ` (copy ${example} to start)`;
    throw new Error(`${path} is missing${hint}`);
  }
  const parsed = parseConfigFile(kind, text);
  if (!parsed.ok) throw new Error(`${path}:\n  ${parsed.issues.join("\n  ")}`);
  return parsed.value;
}
