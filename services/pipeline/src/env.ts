import { z } from "zod";

/** Non-secret settings arrive as environment variables set by CDK (docs/architecture.md#configuration-and-secrets). */
const Shared = z.object({
  TABLE_NAME: z.string().min(1),
  BUCKET_NAME: z.string().min(1),
  AWS_REGION: z.string().min(1).optional(),
});

export const DiscoverEnv = Shared.extend({
  EVALUATE_QUEUE_URL: z.url(),
  TAILOR_QUEUE_URL: z.url(),
  /** Overrides `DEFAULT_ENQUEUE_CAP`. */
  ENQUEUE_CAP: z.coerce.number().int().positive().optional(),
});
export type DiscoverEnv = z.infer<typeof DiscoverEnv>;

export const EvaluateEnv = Shared.extend({
  /** Secrets Manager ARN (or name) of the Anthropic API key; read once per container. */
  ANTHROPIC_KEY_SECRET: z.string().min(1),
  TAILOR_QUEUE_URL: z.url(),
});
export type EvaluateEnv = z.infer<typeof EvaluateEnv>;

export const TailorEnv = Shared.extend({
  ANTHROPIC_KEY_SECRET: z.string().min(1),
  /** Where the Typst layer puts the binary; `findTypst` also checks the usual places. */
  TYPST_PATH: z.string().min(1).optional(),
  /** The bundled `templates/` directory (set by CDK's bundling hook). */
  JA_TEMPLATES_DIR: z.string().min(1).optional(),
});
export type TailorEnv = z.infer<typeof TailorEnv>;

export const DigestEnv = Shared.extend({
  ALERT_TOPIC_ARN: z.string().min(1),
  /** The web app's URL, for the links in the digest. */
  WEB_URL: z.url().optional(),
});
export type DigestEnv = z.infer<typeof DigestEnv>;

/** The lease sweeper only touches the table. */
export const SweeperEnv = Shared;
export type SweeperEnv = z.infer<typeof SweeperEnv>;

export function readEnv<S extends z.ZodType>(schema: S, source: NodeJS.ProcessEnv): z.infer<S> {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const missing = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    throw new Error(`invalid Lambda environment: ${missing}`);
  }
  return parsed.data;
}
