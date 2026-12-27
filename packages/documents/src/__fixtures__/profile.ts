import { readFileSync } from "node:fs";
import { parseConfigFile, type AnswerBank, type Profile } from "@job-agent/core";

/** The committed, fictional example files (never the owner's real ones). */
function repoFile(path: string): string {
  return readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8");
}

export function exampleProfile(): Profile {
  const parsed = parseConfigFile("profile", repoFile("profile/profile.example.yaml"));
  if (!parsed.ok) throw new Error(parsed.issues.join("\n"));
  return parsed.value;
}

export function exampleAnswers(): AnswerBank {
  const parsed = parseConfigFile("answers", repoFile("profile/answers.example.yaml"));
  if (!parsed.ok) throw new Error(parsed.issues.join("\n"));
  return parsed.value;
}

export { SAMPLE_TAILORED_RESUME as tailored } from "../sample.ts";
