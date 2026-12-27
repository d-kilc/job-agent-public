import Anthropic from "@anthropic-ai/sdk";

export interface ClientOptions {
  /** Explicit key (AWS: from Secrets Manager). Omit locally: the SDK finds `ant auth login` or `ANTHROPIC_API_KEY`. */
  apiKey?: string;
  /** Per-request timeout in milliseconds (the SDK's unit for TypeScript). */
  timeoutMs?: number;
  /** Transient-error retries done by the SDK; we never add a loop of our own. */
  maxRetries?: number;
}

export const DEFAULT_TIMEOUT_MS = 120_000;

/** The one place an Anthropic client is constructed. */
export function createClient(options: ClientOptions = {}): Anthropic {
  return new Anthropic({
    ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
    timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxRetries: options.maxRetries ?? 2,
  });
}

export { Anthropic };
