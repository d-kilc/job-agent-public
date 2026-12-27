import { readFileSync } from "node:fs";
import { join } from "node:path";
import { configKey, type ObjectStore } from "@job-agent/store";

const ROOT = join(import.meta.dirname, "../../../..");

/** The committed, fictional example files (never the owner's real profile). */
export function exampleYaml(name: "profile" | "preferences" | "answers"): string {
  return readFileSync(join(ROOT, "profile", `${name}.example.yaml`), "utf8");
}

export const COMPANIES_YAML = `version: 1
companies:
  - name: Acme
    ats: greenhouse
    token: acme
  - name: Dormant
    ats: lever
    token: dormant
    enabled: false
`;

/** Puts the example config files into an object store, as `ja config push` would. */
export async function seedConfig(objects: ObjectStore): Promise<void> {
  await objects.put(configKey("profile"), exampleYaml("profile"));
  await objects.put(configKey("preferences"), exampleYaml("preferences"));
  await objects.put(configKey("answers"), exampleYaml("answers"));
  await objects.put(configKey("companies"), COMPANIES_YAML);
}
