import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { PublishCommand, SNSClient } from "@aws-sdk/client-sns";
import type { InboxEvent } from "@job-agent/core";
import {
  CLASSIFY_EMAIL_CALL_ESTIMATE,
  classifyEmail,
  createClient,
  estimateCostUsd,
  resolveStepConfig,
  structuredCaller,
} from "@job-agent/llm";
import {
  processInboundEmail,
  type EmailClassifier,
  type InboxResult,
  type StageLogger,
} from "@job-agent/pipeline";
import { createConfigLoader, createStore, inboxRawKey, type Store } from "@job-agent/store";
import type { Context, SESEvent } from "aws-lambda";
import { readEnv } from "./env.ts";
import { gate } from "./gate.ts";
import {
  INBOX_METRIC,
  asStageLogger,
  createLogger,
  createMetrics,
  type InboxMetrics,
} from "./observability.ts";
import { parseRawEmail } from "./parse.ts";

export interface InboxHandlerDeps {
  store: Store;
  now: () => Date;
  log: StageLogger;
  metrics: InboxMetrics;
  /** The address whose forwarding filter relays job mail (`INBOX_FORWARDER`). */
  forwarder: string;
  /** Built lazily, so mail the rules handle never needs the Anthropic key. */
  classifier?: () => Promise<{ classify: EmailClassifier; plannedCallUsd: number } | null>;
  /** The daily LLM cap, from the preferences in the bucket. */
  budgetUsd?: () => Promise<number>;
  alert?: (event: InboxEvent) => Promise<void>;
}

export type RecordOutcome =
  | { messageId: string; outcome: "refused"; reason: string }
  | { messageId: string; outcome: InboxResult["outcome"] };

/**
 * The inbox Lambda (docs/email.md#processing-option-a), invoked by the SES receipt rule after the
 * raw message is in S3. Logs message ids, kinds and outcomes, never addresses, subjects or text
 * (invariant 5). A thrown error makes Lambda retry the event; processing is idempotent.
 */
export function createInboxHandler(deps: InboxHandlerDeps) {
  return async (event: SESEvent): Promise<RecordOutcome[]> => {
    const outcomes: RecordOutcome[] = [];
    try {
      for (const record of event.Records) {
        const { mail, receipt } = record.ses;
        const messageId = mail.messageId;
        deps.metrics.count(INBOX_METRIC.received);
        const verdict = gate(mail, receipt, deps.forwarder);
        if (!verdict.ok) {
          deps.log.warn("email refused", { messageId, reason: verdict.reason });
          deps.metrics.count(INBOX_METRIC.refused);
          outcomes.push({ messageId, outcome: "refused", reason: verdict.reason });
          continue;
        }
        const raw = await deps.store.objects.getBytes(inboxRawKey(messageId));
        if (raw === null) {
          // SES writes the object before invoking, so this means the S3 action failed: throw, so
          // the retries and then the failure queue (and its alarm) surface it.
          deps.log.error("raw email missing", { messageId });
          throw new Error(`raw email ${messageId} is missing`);
        }
        const receivedAt = new Date(mail.timestamp).toISOString();
        const email = await parseRawEmail(raw, { messageId, receivedAt });

        const fallback = deps.classifier === undefined ? null : await deps.classifier();
        const limitUsd =
          fallback === null || deps.budgetUsd === undefined
            ? null
            : await deps.budgetUsd().catch((error: unknown) => {
                // No readable preferences: rules only, rather than guessing a budget.
                deps.log.warn("could not read the LLM budget", {
                  kind: error instanceof Error ? error.name : "unknown",
                });
                return null;
              });
        const result = await processInboundEmail(
          {
            store: deps.store,
            now: deps.now,
            log: deps.log,
            alert: deps.alert,
            ...(fallback !== null && limitUsd !== null
              ? {
                  classify: fallback.classify,
                  budget: { limitUsd, plannedCallUsd: fallback.plannedCallUsd },
                }
              : {}),
          },
          email,
        );
        if (result.outcome === "processed") {
          const e = result.event;
          if (e.jobId === null) deps.metrics.count(INBOX_METRIC.unmatched);
          if (e.action.type === "status_changed") deps.metrics.count(INBOX_METRIC.statusChanges);
          if (e.action.type === "suggested") deps.metrics.count(INBOX_METRIC.suggestions);
          if (e.action.type === "code_stored") deps.metrics.count(INBOX_METRIC.codesRelayed);
          if (e.llm !== null) deps.metrics.usd(INBOX_METRIC.llmCostUsd, e.llm.usage.costUsd);
        }
        outcomes.push({ messageId, outcome: result.outcome });
      }
      return outcomes;
    } finally {
      deps.metrics.flush();
    }
  };
}

/** The alert for an interview request: a link only, no company or email content (as D-028). */
export function interviewAlert(webUrl: string | null, event: InboxEvent) {
  const link =
    webUrl === null || event.jobId === null
      ? "Open the job-agent web app."
      : `${webUrl.replace(/\/$/, "")}/applications/${encodeURIComponent(event.jobId)}`;
  return {
    subject: "job-agent: an interview request arrived",
    message: `An email asking to schedule an interview was linked to one of your applications.\n\n${link}`,
  };
}

let live: ReturnType<typeof createInboxHandler> | undefined;

export function handler(event: SESEvent, context: Context) {
  if (live === undefined) {
    const env = readEnv(process.env);
    const logger = createLogger();
    logger.addContext(context);
    const store = createStore({
      tableName: env.TABLE_NAME,
      bucket: env.BUCKET_NAME,
      region: env.AWS_REGION,
    });
    const config = createConfigLoader(store.objects);
    const log = asStageLogger(logger);
    const secrets = new SecretsManagerClient({ region: env.AWS_REGION });
    const sns = new SNSClient({ region: env.AWS_REGION });
    let classifier: Promise<{ classify: EmailClassifier; plannedCallUsd: number } | null> | null =
      null;
    const now = () => new Date();
    live = createInboxHandler({
      store,
      now,
      log,
      metrics: createMetrics(),
      forwarder: env.INBOX_FORWARDER,
      classifier: () => {
        classifier ??= secrets
          .send(new GetSecretValueCommand({ SecretId: env.ANTHROPIC_KEY_SECRET }))
          .then((out) => {
            const apiKey = out.SecretString?.trim() ?? "";
            if (apiKey === "" || apiKey === "unset") {
              log.warn("no Anthropic key: emails no rule claims stay unclassified");
              return null;
            }
            const call = structuredCaller(createClient({ apiKey }));
            const step = resolveStepConfig("classify-email");
            return {
              classify: (email: Parameters<EmailClassifier>[0]) =>
                classifyEmail({ call, now }, email),
              plannedCallUsd: estimateCostUsd(CLASSIFY_EMAIL_CALL_ESTIMATE, 1, step.model),
            };
          })
          .catch((error: unknown) => {
            classifier = null;
            log.warn("could not read the Anthropic key", {
              kind: error instanceof Error ? error.name : "unknown",
            });
            return null;
          });
        return classifier;
      },
      budgetUsd: async () => (await config.load("preferences")).value.spend.dailyLlmBudgetUsd,
      alert: async (inboxEvent) => {
        const { subject, message } = interviewAlert(env.WEB_URL ?? null, inboxEvent);
        await sns.send(
          new PublishCommand({ TopicArn: env.ALERT_TOPIC_ARN, Subject: subject, Message: message }),
        );
      },
    });
  }
  return live(event);
}
