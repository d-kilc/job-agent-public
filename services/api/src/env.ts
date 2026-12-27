import { z } from "zod";

/** Non-secret settings set by CDK (apps/infra/lib/web-stack.ts). */
export const ApiEnv = z.object({
  TABLE_NAME: z.string().min(1),
  BUCKET_NAME: z.string().min(1),
  AWS_REGION: z.string().min(1).optional(),
  TAILOR_QUEUE_URL: z.url(),
  /** Where the Typst layer puts the binary; `findTypst` also checks the usual places. */
  TYPST_PATH: z.string().min(1).optional(),
  /** The bundled `templates/` directory (set by CDK's bundling hook). */
  JA_TEMPLATES_DIR: z.string().min(1).optional(),
});
export type ApiEnv = z.infer<typeof ApiEnv>;

export function readEnv(source: NodeJS.ProcessEnv): ApiEnv {
  const parsed = ApiEnv.safeParse(source);
  if (!parsed.success) {
    const missing = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    throw new Error(`invalid Lambda environment: ${missing}`);
  }
  return parsed.data;
}
