import { NoSuchKey, PutObjectCommand, S3ServiceException } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { createS3ObjectStore } from "./s3.ts";
import { PreconditionFailedError } from "./types.ts";

function fakeClient(send: (command: unknown) => unknown) {
  return { send: vi.fn(send) };
}

describe("s3 object store", () => {
  it("sends the ETag preconditions S3 understands", async () => {
    const client = fakeClient(() => ({ ETag: '"new"' }));
    const store = createS3ObjectStore({ bucket: "b", client: client as never });
    await store.put("config/profile.yaml", "x", { ifMatch: '"old"', contentType: "text/yaml" });
    const command = client.send.mock.calls[0]?.[0];
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect((command as PutObjectCommand).input).toEqual({
      Bucket: "b",
      Key: "config/profile.yaml",
      Body: "x",
      ContentType: "text/yaml",
      IfMatch: '"old"',
      IfNoneMatch: undefined,
    });
  });

  it("maps 412 and 409 to PreconditionFailedError and keeps the cause", async () => {
    for (const httpStatusCode of [412, 409]) {
      const client = fakeClient(() => {
        throw new S3ServiceException({
          name: httpStatusCode === 412 ? "PreconditionFailed" : "ConditionalRequestConflict",
          $fault: "client",
          $metadata: { httpStatusCode },
        });
      });
      const store = createS3ObjectStore({ bucket: "b", client: client as never });
      const error = await store.put("k", "v", { ifNoneMatch: "*" }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PreconditionFailedError);
      expect((error as PreconditionFailedError).cause).toBeInstanceOf(S3ServiceException);
    }
  });

  it("reads a missing object as null and other failures as errors", async () => {
    const missing = createS3ObjectStore({
      bucket: "b",
      client: fakeClient(() => {
        throw new NoSuchKey({ message: "gone", $metadata: { httpStatusCode: 404 } });
      }) as never,
    });
    expect(await missing.get("k")).toBeNull();

    const broken = createS3ObjectStore({
      bucket: "b",
      client: fakeClient(() => {
        throw new S3ServiceException({
          name: "AccessDenied",
          $fault: "client",
          $metadata: { httpStatusCode: 403 },
        });
      }) as never,
    });
    await expect(broken.get("k")).rejects.toThrow();
  });
});
