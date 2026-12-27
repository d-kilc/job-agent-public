import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3ServiceException,
  type S3Client,
} from "@aws-sdk/client-s3";
import { PreconditionFailedError, type ObjectStore, type PutObjectOptions } from "./types.ts";

export interface S3ObjectStoreOptions {
  bucket: string;
  client: Pick<S3Client, "send">;
}

function isMissing(error: unknown): boolean {
  return (
    error instanceof NoSuchKey ||
    error instanceof NotFound ||
    (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404)
  );
}

/** S3 answers 412 when `If-Match`/`If-None-Match` fails, and 409 when a concurrent write is in flight. */
function isPreconditionFailure(error: unknown): boolean {
  if (!(error instanceof S3ServiceException)) return false;
  const status = error.$metadata.httpStatusCode;
  return (
    status === 412 ||
    status === 409 ||
    error.name === "PreconditionFailed" ||
    error.name === "ConditionalRequestConflict"
  );
}

/** Text objects in the artifacts bucket with ETag-based conditional writes. */
export function createS3ObjectStore(options: S3ObjectStoreOptions): ObjectStore {
  const Bucket = options.bucket;
  return {
    get: async (key) => {
      try {
        const out = await options.client.send(new GetObjectCommand({ Bucket, Key: key }));
        const body = (await out.Body?.transformToString("utf8")) ?? "";
        return { body, etag: out.ETag ?? "" };
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    head: async (key) => {
      try {
        const out = await options.client.send(new HeadObjectCommand({ Bucket, Key: key }));
        return { etag: out.ETag ?? "" };
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    put: async (key, body, putOptions: PutObjectOptions = {}) => {
      try {
        const out = await options.client.send(
          new PutObjectCommand({
            Bucket,
            Key: key,
            Body: body,
            ContentType: putOptions.contentType ?? "application/octet-stream",
            IfMatch: putOptions.ifMatch,
            IfNoneMatch: putOptions.ifNoneMatch,
          }),
        );
        return { etag: out.ETag ?? "" };
      } catch (error) {
        if (isPreconditionFailure(error)) throw new PreconditionFailedError(key, { cause: error });
        throw error;
      }
    },
    list: async (prefix) => {
      const found: string[] = [];
      let ContinuationToken: string | undefined;
      do {
        const out = await options.client.send(
          new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken }),
        );
        for (const object of out.Contents ?? []) {
          if (object.Key !== undefined) found.push(object.Key);
        }
        ContinuationToken = out.IsTruncated === true ? out.NextContinuationToken : undefined;
      } while (ContinuationToken !== undefined);
      return found.sort((a, b) => (a < b ? -1 : 1));
    },
    delete: async (key) => {
      await options.client.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
    putBytes: async (key, body, contentType) => {
      const out = await options.client.send(
        new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType }),
      );
      return { etag: out.ETag ?? "" };
    },
    getBytes: async (key) => {
      try {
        const out = await options.client.send(new GetObjectCommand({ Bucket, Key: key }));
        return (await out.Body?.transformToByteArray()) ?? new Uint8Array();
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
  };
}
