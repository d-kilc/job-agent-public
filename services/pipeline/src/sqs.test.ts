import { SendMessageBatchCommand } from "@aws-sdk/client-sqs";
import { describe, expect, it, vi } from "vitest";
import { createEnqueuer, parseEvaluateMessage } from "./sqs.ts";

describe("enqueuer", () => {
  it("sends ten ids per request with one message each", async () => {
    const send = vi.fn((_command: SendMessageBatchCommand) => Promise.resolve({ Failed: [] }));
    const enqueue = createEnqueuer({ send } as never, "https://sqs/queue");
    const ids = Array.from({ length: 23 }, (_, i) => `greenhouse:acme:${i}`);
    await enqueue(ids);
    expect(send).toHaveBeenCalledTimes(3);
    const first = send.mock.calls[0]?.[0];
    if (first === undefined) throw new Error("no call");
    expect(first).toBeInstanceOf(SendMessageBatchCommand);
    expect(first.input.QueueUrl).toBe("https://sqs/queue");
    expect(first.input.Entries).toHaveLength(10);
    expect(parseEvaluateMessage(first.input.Entries?.[0]?.MessageBody ?? "")).toEqual({
      jobId: "greenhouse:acme:0",
    });
  });

  it("throws when SQS rejects part of a batch", async () => {
    const send = vi.fn(() =>
      Promise.resolve({ Failed: [{ Id: "1", Code: "Err", Message: "nope", SenderFault: true }] }),
    );
    const enqueue = createEnqueuer({ send } as never, "https://sqs/queue");
    await expect(enqueue(["greenhouse:acme:1", "greenhouse:acme:2"])).rejects.toThrow(/rejected/);
  });

  it("rejects a message body that is not a job id", () => {
    expect(() => parseEvaluateMessage('{"jobId":"nope"}')).toThrow();
  });
});
