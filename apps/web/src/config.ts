import { WebConfig } from "@job-agent/core";

export const CONFIG_PATH = "/config.json";

/**
 * Runtime configuration, generated at deploy time and served next to the app
 * (docs/frontend-and-api.md#hosting). The build itself knows nothing about the environment.
 */
export async function loadWebConfig(fetchImpl: typeof fetch = fetch): Promise<WebConfig> {
  const response = await fetchImpl(CONFIG_PATH, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`Could not load ${CONFIG_PATH}: HTTP ${String(response.status)}`);
  }
  const parsed = WebConfig.safeParse(await response.json());
  if (!parsed.success) {
    throw new Error(`${CONFIG_PATH} is not a valid web configuration`);
  }
  return parsed.data;
}
