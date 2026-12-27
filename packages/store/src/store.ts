import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import { createDynamoStore } from "./dynamo.ts";
import { createS3ObjectStore } from "./s3.ts";
import type { Store } from "./types.ts";

export interface StoreConfig {
  tableName: string;
  bucket: string;
  /** DynamoDB Local, e.g. http://localhost:8000. Unset in AWS. */
  dynamoEndpoint?: string;
  region?: string;
  now?: () => Date;
}

/** The production store: DynamoDB for items, S3 for objects. Credentials come from the environment. */
export function createStore(config: StoreConfig): Store {
  const local = config.dynamoEndpoint !== undefined;
  const client = new DynamoDBClient({
    region: config.region,
    endpoint: config.dynamoEndpoint,
    // DynamoDB Local accepts any credentials; this keeps it from reading the real ones.
    ...(local ? { credentials: { accessKeyId: "local", secretAccessKey: "local" } } : {}),
  });
  return {
    ...createDynamoStore({ tableName: config.tableName, client, now: config.now }),
    objects: createS3ObjectStore({
      bucket: config.bucket,
      client: new S3Client({ region: config.region }),
    }),
  };
}
