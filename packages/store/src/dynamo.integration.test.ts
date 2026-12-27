import { CreateTableCommand, DynamoDBClient, waitUntilTableExists } from "@aws-sdk/client-dynamodb";
import { afterAll, describe } from "vitest";
import { TABLE_DEFINITION, createDynamoStore } from "./dynamo.ts";
import { createMemoryObjectStore } from "./memory.ts";
import { storeContract } from "./store-contract.ts";
import type { Store } from "./types.ts";

/**
 * Runs the store contract against DynamoDB Local (`docker compose up -d`, then
 * `DYNAMODB_ENDPOINT=http://localhost:8000 pnpm test`). CI starts it as a service container.
 * Without the endpoint the suite is skipped, so unit runs never need Docker.
 */
const endpoint = process.env.DYNAMODB_ENDPOINT;

describe.skipIf(endpoint === undefined || endpoint === "")(
  "dynamodb store (DynamoDB Local)",
  () => {
    const client = new DynamoDBClient({
      endpoint,
      region: "local",
      credentials: { accessKeyId: "local", secretAccessKey: "local" },
    });
    afterAll(() => {
      client.destroy();
    });

    let counter = 0;
    async function fresh(): Promise<Store> {
      // One table per test keeps tests independent; DynamoDB Local creates them in milliseconds.
      const tableName = `job-agent-test-${process.pid}-${Date.now()}-${counter++}`;
      await client.send(new CreateTableCommand({ TableName: tableName, ...TABLE_DEFINITION }));
      await waitUntilTableExists({ client, maxWaitTime: 30 }, { TableName: tableName });
      return { ...createDynamoStore({ tableName, client }), objects: createMemoryObjectStore() };
    }

    storeContract(fresh);
  },
);
