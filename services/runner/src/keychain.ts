import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";

const run = promisify(execFile);

export const KEYCHAIN_SERVICE = "job-agent";
export const KEYCHAIN_ACCOUNT = "runner-token";
/** Set in CI or a shell to bypass the Keychain (never commit one). */
export const TOKEN_ENV = "JA_RUNNER_TOKEN";

/** 256 random bits, URL-safe. */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export interface Keychain {
  read(): Promise<string | null>;
  write(token: string): Promise<void>;
}

/**
 * The macOS Keychain through `security` (docs/runner.md#authentication): the token never sits in
 * a file. The environment variable wins when set, so tests and CI need no Keychain.
 */
export function createKeychain(env: NodeJS.ProcessEnv = process.env): Keychain {
  return {
    read: async () => {
      const fromEnv = env[TOKEN_ENV]?.trim();
      if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
      try {
        const { stdout } = await run("security", [
          "find-generic-password",
          "-s",
          KEYCHAIN_SERVICE,
          "-a",
          KEYCHAIN_ACCOUNT,
          "-w",
        ]);
        const token = stdout.trim();
        return token === "" ? null : token;
      } catch {
        return null;
      }
    },
    write: async (token) => {
      await run("security", [
        "add-generic-password",
        "-U",
        "-s",
        KEYCHAIN_SERVICE,
        "-a",
        KEYCHAIN_ACCOUNT,
        "-w",
        token,
      ]);
    },
  };
}
