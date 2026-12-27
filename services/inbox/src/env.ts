import { z } from "zod";

/** Non-secret settings, set by CDK (apps/infra/lib/inbox-stack.ts). */
export const InboxEnv = z.object({
  TABLE_NAME: z.string().min(1),
  BUCKET_NAME: z.string().min(1),
  AWS_REGION: z.string().min(1).optional(),
  /** Secrets Manager ARN of the Anthropic key, for the classification fallback. */
  ANTHROPIC_KEY_SECRET: z.string().min(1),
  ALERT_TOPIC_ARN: z.string().min(1),
  /** The web app's URL, for the link in an interview alert. */
  WEB_URL: z.url().optional(),
  /**
   * The address whose forwarding filter sends job mail here (`INBOX_FORWARDER`). Mail whose
   * envelope sender is not this address (any `+tag` allowed) is refused.
   */
  INBOX_FORWARDER: z.email(),
});
export type InboxEnv = z.infer<typeof InboxEnv>;

export function readEnv(source: NodeJS.ProcessEnv): InboxEnv {
  const parsed = InboxEnv.safeParse(source);
  if (!parsed.success) {
    const keys = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    throw new Error(`invalid Lambda environment: ${keys}`);
  }
  return parsed.data;
}
