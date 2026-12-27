import { Logger } from "@aws-lambda-powertools/logger";
import { S3Client } from "@aws-sdk/client-s3";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import { handle, type LambdaEvent } from "@hono/aws-lambda";
import { buildCoverLetterData, findTypst, renderDocument } from "@job-agent/documents";
import { createConfigLoader, createStore } from "@job-agent/store";
import type { Context } from "aws-lambda";
import { createApp, type ApiDeps, type ApiLogger } from "./app.ts";
import { readEnv, type ApiEnv } from "./env.ts";
import { createSigner } from "./presign.ts";

function asApiLogger(logger: Logger): ApiLogger {
  return {
    info: (message, data = {}) => {
      logger.info(message, data);
    },
    warn: (message, data = {}) => {
      logger.warn(message, data);
    },
    error: (message, data = {}) => {
      logger.error(message, data);
    },
  };
}

/**
 * Edited cover letters are rendered here, with the Typst layer. Without a binary (a local run
 * without Typst) the revision keeps its text and drops the PDF, and the log says so once.
 */
function coverLetterRenderer(env: ApiEnv, logger: Logger): ApiDeps["renderCoverLetter"] {
  const typst = findTypst({ env: process.env, explicit: env.TYPST_PATH });
  if (typst === null) {
    logger.warn("typst not found: edited cover letters will have no PDF");
    return null;
  }
  const options = {
    typst,
    ...(env.JA_TEMPLATES_DIR === undefined ? {} : { templatesDir: env.JA_TEMPLATES_DIR }),
  };
  return (profile, letter, job) =>
    renderDocument("cover_letter", buildCoverLetterData(profile, letter, job, new Date()), options);
}

let live: { logger: Logger; run: ReturnType<typeof handle> } | undefined;

/** Lambda entry point behind the HTTP API. Dependencies are built once per container. */
export function handler(event: LambdaEvent, context: Context) {
  if (live === undefined) {
    const env = readEnv(process.env);
    const logger = new Logger({ serviceName: "api" });
    const store = createStore({
      tableName: env.TABLE_NAME,
      bucket: env.BUCKET_NAME,
      region: env.AWS_REGION,
    });
    const sqs = new SQSClient({ region: env.AWS_REGION });
    const app = createApp({
      store,
      sign: createSigner(new S3Client({ region: env.AWS_REGION }), env.BUCKET_NAME),
      config: createConfigLoader(store.objects),
      enqueueTailor: async (jobId) => {
        await sqs.send(
          new SendMessageCommand({
            QueueUrl: env.TAILOR_QUEUE_URL,
            MessageBody: JSON.stringify({ jobId }),
          }),
        );
      },
      renderCoverLetter: coverLetterRenderer(env, logger),
      now: () => new Date(),
      log: asApiLogger(logger),
    });
    live = { logger, run: handle(app) };
  }
  live.logger.addContext(context);
  return live.run(event, context);
}
