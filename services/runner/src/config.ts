import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";

/** Where the runner keeps its non-secret settings; the token is in the Keychain. */
export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.JA_RUNNER_CONFIG ?? join(homedir(), ".config", "job-agent", "runner.json");
}

export const RunnerConfig = z.object({
  /** The web app's origin (the `WebUrl` stack output). */
  apiUrl: z.url(),
  /** Where the runner-only Chrome profile and temp files live. */
  stateDir: z.string().min(1),
});
export type RunnerConfig = z.infer<typeof RunnerConfig>;

export async function readConfig(
  env: NodeJS.ProcessEnv = process.env,
): Promise<RunnerConfig | null> {
  const fromEnv = env.JA_API_URL;
  const stateDir = env.JA_RUNNER_STATE_DIR ?? join(homedir(), ".local", "share", "job-agent");
  if (fromEnv !== undefined && fromEnv !== "")
    return RunnerConfig.parse({ apiUrl: fromEnv, stateDir });
  try {
    const text = await readFile(configPath(env), "utf8");
    return RunnerConfig.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

export async function writeConfig(
  config: RunnerConfig,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const path = configPath(env);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  return path;
}
