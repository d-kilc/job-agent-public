import { SendMessageBatchCommand, type SQSClient } from "@aws-sdk/client-sqs";
import { JobId } from "@job-agent/core";
import { z } from "zod";

/** The body of an evaluate-queue or tailor-queue message: one job id. */
export const JobMessage = z.object({ jobId: JobId });
export type JobMessage = z.infer<typeof JobMessage>;
export const EvaluateMessage = JobMessage;
export type EvaluateMessage = JobMessage;

export const SQS_BATCH_SIZE = 10;

export function parseJobMessage(body: string): JobMessage {
  return JobMessage.parse(JSON.parse(body));
}
export const parseEvaluateMessage = parseJobMessage;

/** Sends one message per job id, ten at a time. A partial failure throws so the run is retried. */
export function createEnqueuer(client: Pick<SQSClient, "send">, queueUrl: string) {
  return async (jobIds: readonly JobId[]): Promise<void> => {
    for (let i = 0; i < jobIds.length; i += SQS_BATCH_SIZE) {
      const batch = jobIds.slice(i, i + SQS_BATCH_SIZE);
      const out = await client.send(
        new SendMessageBatchCommand({
          QueueUrl: queueUrl,
          Entries: batch.map((jobId, index) => ({
            Id: String(index),
            MessageBody: JSON.stringify({ jobId } satisfies JobMessage),
          })),
        }),
      );
      const failed = out.Failed ?? [];
      if (failed.length > 0) {
        throw new Error(
          `${failed.length} of ${batch.length} queue messages were rejected: ${failed
            .map((f) => `${f.Id ?? "?"}: ${f.Code ?? ""} ${f.Message ?? ""}`)
            .join("; ")}`,
        );
      }
    }
  };
}
