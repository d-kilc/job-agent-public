import { GetSecretValueCommand, type SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

/** What apps/infra creates the secret with (UNSET_SECRET_VALUE in lib/data-stack.ts). */
export const UNSET_SECRET_VALUE = "unset";

const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

/**
 * Reads a secret string once per container (docs/infrastructure.md#conventions: fetched at cold
 * start, cached, never in environment variables). The value is returned, never logged.
 */
export function createSecretReader(client: Pick<SecretsManagerClient, "send">) {
  const cache = new Map<string, Promise<string>>();
  return (secretId: string): Promise<string> => {
    const cached = cache.get(secretId);
    if (cached) return cached;
    const pending = client
      .send(new GetSecretValueCommand({ SecretId: secretId }))
      .then((out) => {
        const value = out.SecretString?.trim() ?? "";
        if (value === "" || value === UNSET_SECRET_VALUE) {
          throw new Error(`secret ${secretId} is not set: run aws secretsmanager put-secret-value`);
        }
        // The values are sent as HTTP headers; a control character (a stray arrow key pasted into
        // a hidden prompt, say) otherwise fails every call with an opaque UND_ERR_INVALID_ARG.
        if (!PRINTABLE_ASCII.test(value)) {
          throw new Error(
            `secret ${secretId} contains control or non-ASCII characters: store it again`,
          );
        }
        return value;
      })
      .catch((error: unknown) => {
        cache.delete(secretId);
        throw error;
      });
    cache.set(secretId, pending);
    return pending;
  };
}
