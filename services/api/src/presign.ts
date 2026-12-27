import { GetObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { ArtifactSigner } from "@job-agent/pipeline";

/**
 * Presigned URLs signed with the function's own credentials, so they can only do what the
 * function may: read `jobs/*` and `attempts/*`, write `attempts/*`. Keys are validated by the
 * route (or built from a job) before they get here.
 */
export function createSigner(client: S3Client, bucket: string): ArtifactSigner {
  return {
    getUrl: (key, ttlSeconds, contentDisposition) =>
      getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
          ResponseContentDisposition: contentDisposition,
        }),
        { expiresIn: ttlSeconds },
      ),
    putUrl: (key, ttlSeconds, contentType) =>
      getSignedUrl(
        client,
        new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }),
        { expiresIn: ttlSeconds },
      ),
  };
}
