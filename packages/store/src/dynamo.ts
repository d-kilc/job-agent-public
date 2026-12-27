import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
  type CreateTableCommandInput,
  type DynamoDBClient,
} from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand,
  BatchWriteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type NativeAttributeValue,
  type QueryCommandInput,
} from "@aws-sdk/lib-dynamodb";
import {
  Application,
  DEFAULT_FLAGS,
  DEFAULT_RUNNER_STATE,
  DiscoveryRunRecord,
  DocumentRevision,
  Flags,
  FormQuestions,
  InboxEvent,
  JobEvaluation,
  JobRecord,
  LlmSpendDay,
  OpenQuestion,
  RunnerState,
  SubmissionAttempt,
  SubmissionCounter,
  CompanySubmission,
  VERIFICATION_CODE_TTL_MINUTES,
  VerificationCode,
  inboxPlacement,
  isoDay,
  toJobRecord,
  type ApplicationStatus,
  type DiscoveryAts,
  type Job,
} from "@job-agent/core";
import { z } from "zod";
import {
  applicationGsiSk,
  companyGsiPk,
  companySubmissionPk,
  UNMATCHED_EMAIL_RETENTION_DAYS,
  inboxGsiPk,
  keys,
  openQuestionGsiPk,
  statusGsiPk,
  ttlFor,
} from "./keys.ts";
import type {
  ApplicationRepository,
  AttemptRepository,
  CounterRepository,
  EvaluationRepository,
  FlagRepository,
  FormQuestionRepository,
  InboxRepository,
  JobRepository,
  OpenQuestionRepository,
  Page,
  PageOptions,
  RevisionRepository,
  RunRepository,
  RunnerRepository,
  VerificationCodeRepository,
} from "./types.ts";

type Item = Record<string, NativeAttributeValue>;

export interface DynamoStoreOptions {
  tableName: string;
  client: DynamoDBClient;
  now?: () => Date;
}

/** DynamoDB's page size cap on the query side; one BatchGet takes at most 100 keys. */
const BATCH_GET_SIZE = 100;
/** One BatchWrite takes at most 25 requests. */
const BATCH_WRITE_SIZE = 25;

const JobSummarySchema = z.object({
  id: z.string(),
  companyToken: z.string(),
  companyName: z.string(),
  title: z.string(),
  postedAt: z.string().nullable(),
  firstSeenAt: z.string(),
  lastSeenAt: z.string(),
  contentHash: z.string(),
  missedRuns: z.number().int().nonnegative(),
});

const SUMMARY_PROJECTION = {
  ProjectionExpression:
    "#id, #companyToken, #companyName, #title, #postedAt, #firstSeenAt, #lastSeenAt, #contentHash, #missedRuns",
  ExpressionAttributeNames: {
    "#id": "id",
    "#companyToken": "companyToken",
    "#companyName": "companyName",
    "#title": "title",
    "#postedAt": "postedAt",
    "#firstSeenAt": "firstSeenAt",
    "#lastSeenAt": "lastSeenAt",
    "#contentHash": "contentHash",
    "#missedRuns": "missedRuns",
  },
};

function isConditionFailure(error: unknown): boolean {
  return (
    error instanceof ConditionalCheckFailedException ||
    (error instanceof Error && error.name === "ConditionalCheckFailedException")
  );
}

function encodeCursor(key: Item | undefined): string | null {
  return key === undefined ? null : Buffer.from(JSON.stringify(key)).toString("base64url");
}

function decodeCursor(cursor: string | null | undefined): Item | undefined {
  if (cursor === undefined || cursor === null || cursor === "") return undefined;
  const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  return z.record(z.string(), z.unknown()).parse(parsed);
}

/**
 * The single-table implementation (docs/data-model.md). Every item carries its entity's attributes
 * plus the key attributes; reads validate with the core schema, which also drops the key attributes.
 */
export function createDynamoStore(options: DynamoStoreOptions): {
  jobs: JobRepository;
  applications: ApplicationRepository;
  evaluations: EvaluationRepository;
  revisions: RevisionRepository;
  formQuestions: FormQuestionRepository;
  openQuestions: OpenQuestionRepository;
  attempts: AttemptRepository;
  inbox: InboxRepository;
  codes: VerificationCodeRepository;
  runner: RunnerRepository;
  runs: RunRepository;
  flags: FlagRepository;
  counters: CounterRepository;
} {
  const doc = DynamoDBDocumentClient.from(options.client, {
    marshallOptions: { removeUndefinedValues: true },
  });
  const TableName = options.tableName;
  const now = options.now ?? (() => new Date());

  async function getItem<S extends z.ZodType>(key: Item, schema: S): Promise<z.infer<S> | null> {
    const out = await doc.send(new GetCommand({ TableName, Key: key, ConsistentRead: true }));
    return out.Item === undefined ? null : schema.parse(out.Item);
  }

  /** Puts with a condition; false when the condition failed. Other errors propagate. */
  async function conditionalPut(input: {
    Item: Item;
    ConditionExpression: string;
    ExpressionAttributeNames?: Record<string, string>;
    ExpressionAttributeValues?: Item;
  }): Promise<boolean> {
    try {
      await doc.send(new PutCommand({ TableName, ...input }));
      return true;
    } catch (error) {
      if (isConditionFailure(error)) return false;
      throw error;
    }
  }

  async function queryAll(input: Omit<QueryCommandInput, "TableName">): Promise<Item[]> {
    const items: Item[] = [];
    let ExclusiveStartKey: Item | undefined;
    do {
      const out = await doc.send(new QueryCommand({ TableName, ...input, ExclusiveStartKey }));
      items.push(...(out.Items ?? []));
      ExclusiveStartKey = out.LastEvaluatedKey;
    } while (ExclusiveStartKey !== undefined);
    return items;
  }

  /** Whole items for the given keys (BatchGet, unprocessed keys retried), in no particular order. */
  async function batchGet(
    allKeys: Item[],
    projection?: typeof SUMMARY_PROJECTION,
  ): Promise<Item[]> {
    const items: Item[] = [];
    for (let i = 0; i < allKeys.length; i += BATCH_GET_SIZE) {
      let Keys = allKeys.slice(i, i + BATCH_GET_SIZE);
      while (Keys.length > 0) {
        const out = await doc.send(
          new BatchGetCommand({ RequestItems: { [TableName]: { Keys, ...projection } } }),
        );
        items.push(...(out.Responses?.[TableName] ?? []));
        Keys = out.UnprocessedKeys?.[TableName]?.Keys ?? [];
      }
    }
    return items;
  }

  /** Puts the found items back in the order of `ids`, dropping the missing ones. */
  function inOrder<T>(ids: readonly string[], found: T[], idOf: (item: T) => string): T[] {
    const byId = new Map(found.map((item) => [idOf(item), item]));
    return ids.flatMap((id) => {
      const item = byId.get(id);
      return item ? [item] : [];
    });
  }

  async function deleteKeys(allKeys: Item[]): Promise<void> {
    for (let i = 0; i < allKeys.length; i += BATCH_WRITE_SIZE) {
      let requests = allKeys
        .slice(i, i + BATCH_WRITE_SIZE)
        .map((Key) => ({ DeleteRequest: { Key } }));
      while (requests.length > 0) {
        const out = await doc.send(
          new BatchWriteCommand({ RequestItems: { [TableName]: requests } }),
        );
        requests = (out.UnprocessedItems?.[TableName] ?? []).flatMap((request) =>
          request.DeleteRequest?.Key ? [{ DeleteRequest: { Key: request.DeleteRequest.Key } }] : [],
        );
      }
    }
  }

  const jobs: JobRepository = {
    get: (jobId) => getItem(keys.job(jobId), JobRecord),

    create: (job: Job) =>
      conditionalPut({
        Item: {
          ...keys.job(job.id),
          ...toJobRecord(job),
          gsi1pk: companyGsiPk(job.ats, job.companyToken),
          gsi1sk: `JOB#${job.firstSeenAt}`,
        },
        ConditionExpression: "attribute_not_exists(pk)",
      }),

    markSeen: async (jobId, seen) => {
      try {
        await doc.send(
          new UpdateCommand({
            TableName,
            Key: keys.job(jobId),
            UpdateExpression: "SET #lastSeenAt = :seen, #contentHash = :hash, #missedRuns = :zero",
            ConditionExpression: "attribute_exists(pk)",
            ExpressionAttributeNames: {
              "#lastSeenAt": "lastSeenAt",
              "#contentHash": "contentHash",
              "#missedRuns": "missedRuns",
            },
            ExpressionAttributeValues: {
              ":seen": seen.lastSeenAt,
              ":hash": seen.contentHash,
              ":zero": 0,
            },
          }),
        );
      } catch (error) {
        if (!isConditionFailure(error)) throw error;
      }
    },

    recordMiss: async (jobId) => {
      const out = await doc.send(
        new UpdateCommand({
          TableName,
          Key: keys.job(jobId),
          UpdateExpression: "ADD #missedRuns :one",
          ConditionExpression: "attribute_exists(pk)",
          ExpressionAttributeNames: { "#missedRuns": "missedRuns" },
          ExpressionAttributeValues: { ":one": 1 },
          ReturnValues: "UPDATED_NEW",
        }),
      );
      return z.object({ missedRuns: z.number().int() }).parse(out.Attributes).missedRuns;
    },

    listByCompany: async (ats: DiscoveryAts, token: string) => {
      const items = await queryAll({
        IndexName: "gsi1",
        KeyConditionExpression: "#gsi1pk = :company AND begins_with(#gsi1sk, :prefix)",
        ...SUMMARY_PROJECTION,
        ExpressionAttributeNames: {
          ...SUMMARY_PROJECTION.ExpressionAttributeNames,
          "#gsi1pk": "gsi1pk",
          "#gsi1sk": "gsi1sk",
        },
        ExpressionAttributeValues: { ":company": companyGsiPk(ats, token), ":prefix": "JOB#" },
      });
      return items.map((item) => JobSummarySchema.parse(item));
    },

    summaries: async (jobIds) => {
      const items = await batchGet(
        jobIds.map((id) => keys.job(id)),
        SUMMARY_PROJECTION,
      );
      return inOrder(
        jobIds,
        items.map((item) => JobSummarySchema.parse(item)),
        (summary) => summary.id,
      );
    },

    getMany: async (jobIds) => {
      const items = await batchGet(jobIds.map((id) => keys.job(id)));
      return inOrder(
        jobIds,
        items.map((item) => JobRecord.parse(item)),
        (record) => record.id,
      );
    },

    purge: async (jobId) => {
      const items = await queryAll({
        KeyConditionExpression: "#pk = :pk",
        ProjectionExpression: "#pk, #sk",
        ExpressionAttributeNames: { "#pk": "pk", "#sk": "sk" },
        ExpressionAttributeValues: { ":pk": keys.job(jobId).pk },
      });
      const found = items.map((item) => z.object({ pk: z.string(), sk: z.string() }).parse(item));
      await deleteKeys(found);
      return found.length;
    },
  };

  const applications: ApplicationRepository = {
    get: (jobId) => getItem(keys.application(jobId), Application),

    create: (application) =>
      conditionalPut({
        Item: {
          ...keys.application(application.jobId),
          ...application,
          gsi1pk: statusGsiPk(application.status),
          gsi1sk: applicationGsiSk(application.updatedAt, application.jobId),
        },
        ConditionExpression: "attribute_not_exists(pk)",
      }),

    save: (next, expectedStatus, expectedRevisions) =>
      conditionalPut({
        Item: {
          ...keys.application(next.jobId),
          ...next,
          gsi1pk: statusGsiPk(next.status),
          gsi1sk: applicationGsiSk(next.updatedAt, next.jobId),
        },
        ConditionExpression:
          "attribute_exists(pk) AND #status = :expected" +
          (expectedRevisions === undefined
            ? ""
            : expectedRevisions === 0
              ? // Items written before M6 have no counter yet.
                " AND (attribute_not_exists(#revisions) OR #revisions = :revisions)"
              : " AND #revisions = :revisions"),
        ExpressionAttributeNames: {
          "#status": "status",
          ...(expectedRevisions === undefined ? {} : { "#revisions": "revisions" }),
        },
        ExpressionAttributeValues: {
          ":expected": expectedStatus,
          ...(expectedRevisions === undefined ? {} : { ":revisions": expectedRevisions }),
        },
      }),

    // One transaction: the status write conditional on `approved`, and the day's counter
    // conditional on the cap, so two runners can't both claim and the cap can't be exceeded.
    claim: async (next, day, cap) => {
      try {
        await doc.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName,
                  Item: {
                    ...keys.application(next.jobId),
                    ...next,
                    gsi1pk: statusGsiPk(next.status),
                    gsi1sk: applicationGsiSk(next.updatedAt, next.jobId),
                  },
                  ConditionExpression: "attribute_exists(pk) AND #status = :approved",
                  ExpressionAttributeNames: { "#status": "status" },
                  ExpressionAttributeValues: { ":approved": "approved" },
                },
              },
              {
                Update: {
                  TableName,
                  Key: keys.counter(day, "SUBMISSIONS"),
                  UpdateExpression: "ADD #count :one SET #ttl = if_not_exists(#ttl, :ttl)",
                  ConditionExpression: "attribute_not_exists(#count) OR #count < :cap",
                  ExpressionAttributeNames: { "#count": "count", "#ttl": "ttl" },
                  ExpressionAttributeValues: { ":one": 1, ":cap": cap, ":ttl": ttlFor(now()) },
                },
              },
            ],
          }),
        );
        return "claimed";
      } catch (error) {
        if (error instanceof TransactionCanceledException) {
          const reasons = error.CancellationReasons ?? [];
          if (reasons[0]?.Code === "ConditionalCheckFailed") return "lost";
          if (reasons[1]?.Code === "ConditionalCheckFailed") return "cap_reached";
        }
        throw error;
      }
    },

    listByStatus: async (status, pageOptions: PageOptions = {}): Promise<Page<Application>> => {
      const out = await doc.send(
        new QueryCommand({
          TableName,
          IndexName: "gsi1",
          KeyConditionExpression: "#gsi1pk = :status",
          ExpressionAttributeNames: { "#gsi1pk": "gsi1pk" },
          ExpressionAttributeValues: { ":status": statusGsiPk(status) },
          ScanIndexForward: pageOptions.ascending === true,
          Limit: pageOptions.limit,
          ExclusiveStartKey: decodeCursor(pageOptions.cursor),
        }),
      );
      return {
        items: (out.Items ?? []).map((item) => Application.parse(item)),
        cursor: encodeCursor(out.LastEvaluatedKey),
      };
    },

    countByStatus: async (status: ApplicationStatus) => {
      let total = 0;
      let start: Record<string, unknown> | undefined;
      do {
        const out = await doc.send(
          new QueryCommand({
            TableName,
            IndexName: "gsi1",
            KeyConditionExpression: "#gsi1pk = :status",
            ExpressionAttributeNames: { "#gsi1pk": "gsi1pk" },
            ExpressionAttributeValues: { ":status": statusGsiPk(status) },
            Select: "COUNT",
            ExclusiveStartKey: start,
          }),
        );
        total += out.Count ?? 0;
        start = out.LastEvaluatedKey;
      } while (start !== undefined);
      return total;
    },

    listByStatusSince: async (status: ApplicationStatus, since: string) => {
      const items = await queryAll({
        IndexName: "gsi1",
        KeyConditionExpression: "#gsi1pk = :status AND #gsi1sk >= :since",
        ExpressionAttributeNames: { "#gsi1pk": "gsi1pk", "#gsi1sk": "gsi1sk" },
        ExpressionAttributeValues: { ":status": statusGsiPk(status), ":since": since },
      });
      return items.map((item) => Application.parse(item));
    },

    getMany: async (jobIds) => {
      const items = await batchGet(jobIds.map((id) => keys.application(id)));
      return inOrder(
        jobIds,
        items.map((item) => Application.parse(item)),
        (application) => application.jobId,
      );
    },
  };

  const evaluations: EvaluationRepository = {
    put: async (evaluation) => {
      await doc.send(
        new PutCommand({
          TableName,
          Item: { ...keys.evaluation(evaluation.jobId), ...evaluation },
        }),
      );
    },
    get: (jobId) => getItem(keys.evaluation(jobId), JobEvaluation),
  };

  const revisions: RevisionRepository = {
    put: (revision) =>
      conditionalPut({
        Item: { ...keys.revision(revision.jobId, revision.rev), ...revision },
        ConditionExpression: "attribute_not_exists(pk)",
      }),
    get: (jobId, rev) => getItem(keys.revision(jobId, rev), DocumentRevision),
    list: async (jobId) => {
      const items = await queryAll({
        KeyConditionExpression: "#pk = :pk AND begins_with(#sk, :prefix)",
        ExpressionAttributeNames: { "#pk": "pk", "#sk": "sk" },
        ExpressionAttributeValues: { ":pk": keys.job(jobId).pk, ":prefix": "DOC#" },
        ConsistentRead: true,
      });
      return items.map((item) => DocumentRevision.parse(item));
    },
    latest: async (jobId) => {
      const out = await doc.send(
        new QueryCommand({
          TableName,
          KeyConditionExpression: "#pk = :pk AND begins_with(#sk, :prefix)",
          ExpressionAttributeNames: { "#pk": "pk", "#sk": "sk" },
          ExpressionAttributeValues: { ":pk": keys.job(jobId).pk, ":prefix": "DOC#" },
          ScanIndexForward: false,
          Limit: 1,
          ConsistentRead: true,
        }),
      );
      const item = out.Items?.[0];
      return item === undefined ? null : DocumentRevision.parse(item);
    },
  };

  const attempts: AttemptRepository = {
    put: async (attempt) => {
      await doc.send(
        new PutCommand({
          TableName,
          Item: { ...keys.attempt(attempt.jobId, attempt.startedAt), ...attempt },
        }),
      );
    },
    get: (jobId, startedAt) => getItem(keys.attempt(jobId, startedAt), SubmissionAttempt),
    list: async (jobId) => {
      const items = await queryAll({
        KeyConditionExpression: "#pk = :pk AND begins_with(#sk, :prefix)",
        ExpressionAttributeNames: { "#pk": "pk", "#sk": "sk" },
        ExpressionAttributeValues: { ":pk": keys.job(jobId).pk, ":prefix": "ATTEMPT#" },
        ConsistentRead: true,
      });
      return items.map((item) => SubmissionAttempt.parse(item));
    },
  };

  /** Unmatched and dismissed emails expire with their raw mail; linking (a full put) clears it. */
  const inboxItem = (event: InboxEvent) => {
    const placement = inboxPlacement(event);
    return {
      ...keys.inboxEvent(event.id),
      ...event,
      gsi1pk: inboxGsiPk(event, placement),
      gsi1sk: `${event.receivedAt}#${event.id}`,
      ...(placement === "matched"
        ? {}
        : { ttl: ttlFor(new Date(event.receivedAt), UNMATCHED_EMAIL_RETENTION_DAYS) }),
    };
  };

  const queryInbox = async (gsi1pk: string, ascending: boolean, limit?: number) => {
    const input: Omit<QueryCommandInput, "TableName"> = {
      IndexName: "gsi1",
      KeyConditionExpression: "#g = :g",
      ExpressionAttributeNames: { "#g": "gsi1pk" },
      ExpressionAttributeValues: { ":g": gsi1pk },
      ScanIndexForward: ascending,
    };
    if (limit === undefined) return (await queryAll(input)).map((item) => InboxEvent.parse(item));
    const out = await doc.send(new QueryCommand({ TableName, ...input, Limit: limit }));
    return (out.Items ?? []).map((item) => InboxEvent.parse(item));
  };

  const inbox: InboxRepository = {
    put: (event) =>
      conditionalPut({ Item: inboxItem(event), ConditionExpression: "attribute_not_exists(pk)" }),
    get: (id) => getItem(keys.inboxEvent(id), InboxEvent),
    update: (next, expected) =>
      conditionalPut({
        Item: inboxItem(next),
        ConditionExpression: "attribute_exists(pk) AND #g = :expected",
        ExpressionAttributeNames: { "#g": "gsi1pk" },
        ExpressionAttributeValues: {
          ":expected": inboxGsiPk({ jobId: expected === "matched" ? next.jobId : null }, expected),
        },
      }),
    listForJob: (jobId) => queryInbox(inboxGsiPk({ jobId }, "matched"), true),
    list: (placement, limit = 100) =>
      queryInbox(inboxGsiPk({ jobId: null }, placement), false, limit),
    delete: async (id) => {
      await deleteKeys([keys.inboxEvent(id)]);
    },
  };

  const codes: VerificationCodeRepository = {
    put: async (code) => {
      const received = new Date(code.receivedAt);
      await doc.send(
        new PutCommand({
          TableName,
          Item: {
            ...keys.verificationCode(code.receivedAt, code.messageId),
            ...code,
            ttl: Math.floor(received.getTime() / 1000) + VERIFICATION_CODE_TTL_MINUTES * 60,
          },
        }),
      );
    },
    listSince: async (since, at) => {
      // TTL deletion lags by up to days, so expiry is also checked here.
      const items = await queryAll({
        KeyConditionExpression: "#pk = :pk AND #sk >= :since",
        FilterExpression: "#ttl > :now",
        ExpressionAttributeNames: { "#pk": "pk", "#sk": "sk", "#ttl": "ttl" },
        ExpressionAttributeValues: {
          ":pk": "CODE",
          ":since": since,
          ":now": Math.floor(at.getTime() / 1000),
        },
        ScanIndexForward: false,
        ConsistentRead: true,
      });
      return items.map((item) => VerificationCode.parse(item));
    },
  };

  const runner: RunnerRepository = {
    get: async () => (await getItem(keys.runner, RunnerState)) ?? { ...DEFAULT_RUNNER_STATE },
    update: async (patch) => {
      const next: RunnerState = { ...(await runner.get()), ...patch };
      await doc.send(new PutCommand({ TableName, Item: { ...keys.runner, ...next } }));
      return next;
    },
  };

  const formQuestions: FormQuestionRepository = {
    put: async (questions) => {
      await doc.send(
        new PutCommand({
          TableName,
          Item: { ...keys.formQuestions(questions.jobId), ...questions },
        }),
      );
    },
    get: (jobId) => getItem(keys.formQuestions(jobId), FormQuestions),
  };

  const openQuestions: OpenQuestionRepository = {
    get: (id) => getItem(keys.openQuestion(id), OpenQuestion),
    ask: async (question) => {
      const created = await conditionalPut({
        Item: {
          ...keys.openQuestion(question.id),
          ...question,
          gsi1pk: openQuestionGsiPk(question.status),
          gsi1sk: question.createdAt,
        },
        ConditionExpression: "attribute_not_exists(pk)",
      });
      if (!created) {
        for (const jobId of question.jobIds) {
          try {
            await doc.send(
              new UpdateCommand({
                TableName,
                Key: keys.openQuestion(question.id),
                UpdateExpression: "SET #jobIds = list_append(#jobIds, :job)",
                ConditionExpression: "attribute_exists(pk) AND NOT contains(#jobIds, :jobId)",
                ExpressionAttributeNames: { "#jobIds": "jobIds" },
                ExpressionAttributeValues: { ":job": [jobId], ":jobId": jobId },
              }),
            );
          } catch (error) {
            if (!isConditionFailure(error)) throw error;
          }
        }
      }
      const stored = await openQuestions.get(question.id);
      if (stored === null) throw new Error(`open question ${question.id} vanished`);
      return stored;
    },
    markAnswered: async (id, answerId, at) => {
      try {
        const out = await doc.send(
          new UpdateCommand({
            TableName,
            Key: keys.openQuestion(id),
            UpdateExpression:
              "SET #status = :answered, #answeredAt = :at, #answerId = :answerId, #gsi1pk = :gsi",
            ConditionExpression: "attribute_exists(pk)",
            ExpressionAttributeNames: {
              "#status": "status",
              "#answeredAt": "answeredAt",
              "#answerId": "answerId",
              "#gsi1pk": "gsi1pk",
            },
            ExpressionAttributeValues: {
              ":answered": "answered",
              ":at": at,
              ":answerId": answerId,
              ":gsi": openQuestionGsiPk("answered"),
            },
            ReturnValues: "ALL_NEW",
          }),
        );
        return OpenQuestion.parse(out.Attributes);
      } catch (error) {
        if (isConditionFailure(error)) return null;
        throw error;
      }
    },
    listByStatus: async (status) => {
      const items = await queryAll({
        IndexName: "gsi1",
        KeyConditionExpression: "#gsi1pk = :status",
        ExpressionAttributeNames: { "#gsi1pk": "gsi1pk" },
        ExpressionAttributeValues: { ":status": openQuestionGsiPk(status) },
        ScanIndexForward: true,
      });
      return items.map((item) => OpenQuestion.parse(item));
    },
  };

  const runs: RunRepository = {
    put: async (run) => {
      await doc.send(
        new PutCommand({
          TableName,
          Item: {
            ...keys.run(run.startedAt.slice(0, 10), run.startedAt),
            ...run,
            ttl: ttlFor(now()),
          },
        }),
      );
    },
    listForDay: async (day) => {
      const items = await queryAll({
        KeyConditionExpression: "#pk = :pk",
        ExpressionAttributeNames: { "#pk": "pk" },
        ExpressionAttributeValues: { ":pk": `RUN#${day}` },
      });
      return items.map((item) => DiscoveryRunRecord.parse(item));
    },
    latest: async (at) => {
      for (const day of [isoDay(at), isoDay(new Date(at.getTime() - 24 * 60 * 60 * 1000))]) {
        const out = await doc.send(
          new QueryCommand({
            TableName,
            KeyConditionExpression: "#pk = :pk",
            ExpressionAttributeNames: { "#pk": "pk" },
            ExpressionAttributeValues: { ":pk": `RUN#${day}` },
            ScanIndexForward: false,
            Limit: 1,
          }),
        );
        const item = out.Items?.[0];
        if (item !== undefined) return DiscoveryRunRecord.parse(item);
      }
      return null;
    },
  };

  const flags: FlagRepository = {
    get: async () => (await getItem(keys.flags, Flags)) ?? { ...DEFAULT_FLAGS },
    set: async (patch, at) => {
      const current = await flags.get();
      const next: Flags = { ...current, ...patch, updatedAt: at.toISOString() };
      await doc.send(new PutCommand({ TableName, Item: { ...keys.flags, ...next } }));
      return next;
    },
  };

  const counters: CounterRepository = {
    addLlmSpend: async (day, costUsd, calls) => {
      const out = await doc.send(
        new UpdateCommand({
          TableName,
          Key: keys.counter(day, "LLM_COST"),
          UpdateExpression:
            "ADD #costUsd :cost, #calls :calls SET #day = :day, #ttl = if_not_exists(#ttl, :ttl)",
          ExpressionAttributeNames: {
            "#costUsd": "costUsd",
            "#calls": "calls",
            "#day": "day",
            "#ttl": "ttl",
          },
          ExpressionAttributeValues: {
            ":cost": costUsd,
            ":calls": calls,
            ":day": day,
            ":ttl": ttlFor(now()),
          },
          ReturnValues: "ALL_NEW",
        }),
      );
      return LlmSpendDay.parse(out.Attributes);
    },
    llmSpend: async (day) =>
      (await getItem(keys.counter(day, "LLM_COST"), LlmSpendDay)) ?? {
        day,
        costUsd: 0,
        calls: 0,
      },
    reserveSubmission: async (day, cap) => {
      try {
        await doc.send(
          new UpdateCommand({
            TableName,
            Key: keys.counter(day, "SUBMISSIONS"),
            UpdateExpression: "ADD #count :one SET #ttl = if_not_exists(#ttl, :ttl)",
            ConditionExpression: "attribute_not_exists(#count) OR #count < :cap",
            ExpressionAttributeNames: { "#count": "count", "#ttl": "ttl" },
            ExpressionAttributeValues: { ":one": 1, ":cap": cap, ":ttl": ttlFor(now()) },
          }),
        );
        return true;
      } catch (error) {
        if (isConditionFailure(error)) return false;
        throw error;
      }
    },
    submissions: async (day) => {
      const item = await getItem(keys.counter(day, "SUBMISSIONS"), SubmissionCounter);
      return item?.count ?? 0;
    },
    recordCompanySubmission: async (ats, token, jobId, submittedAt) => {
      await doc.send(
        new PutCommand({
          TableName,
          Item: {
            ...keys.companySubmission(ats, token, submittedAt, jobId),
            ...CompanySubmission.parse({ jobId, submittedAt }),
          },
        }),
      );
    },
    companySubmissionsSince: async (ats, token, since) => {
      let count = 0;
      let ExclusiveStartKey: Item | undefined;
      do {
        const out = await doc.send(
          new QueryCommand({
            TableName,
            KeyConditionExpression: "#pk = :pk AND #sk >= :since",
            ExpressionAttributeNames: { "#pk": "pk", "#sk": "sk" },
            ExpressionAttributeValues: { ":pk": companySubmissionPk(ats, token), ":since": since },
            Select: "COUNT",
            ExclusiveStartKey,
          }),
        );
        count += out.Count ?? 0;
        ExclusiveStartKey = out.LastEvaluatedKey;
      } while (ExclusiveStartKey !== undefined);
      return count;
    },
  };

  return {
    jobs,
    applications,
    evaluations,
    revisions,
    formQuestions,
    openQuestions,
    attempts,
    inbox,
    codes,
    runner,
    runs,
    flags,
    counters,
  };
}

/** The table definition the integration tests create locally; it mirrors apps/infra/lib/data-stack.ts. */
export const TABLE_DEFINITION: Omit<CreateTableCommandInput, "TableName"> = {
  AttributeDefinitions: [
    { AttributeName: "pk", AttributeType: "S" },
    { AttributeName: "sk", AttributeType: "S" },
    { AttributeName: "gsi1pk", AttributeType: "S" },
    { AttributeName: "gsi1sk", AttributeType: "S" },
  ],
  KeySchema: [
    { AttributeName: "pk", KeyType: "HASH" },
    { AttributeName: "sk", KeyType: "RANGE" },
  ],
  GlobalSecondaryIndexes: [
    {
      IndexName: "gsi1",
      KeySchema: [
        { AttributeName: "gsi1pk", KeyType: "HASH" },
        { AttributeName: "gsi1sk", KeyType: "RANGE" },
      ],
      Projection: { ProjectionType: "ALL" },
    },
  ],
  BillingMode: "PAY_PER_REQUEST",
};
