import { join } from "node:path";
import { Duration, Stack, type StackProps, Validations } from "aws-cdk-lib";
import type { ITableV2 } from "aws-cdk-lib/aws-dynamodb";
import { Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { SqsEventSource } from "aws-cdk-lib/aws-lambda-event-sources";
import type { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import type { IBucket } from "aws-cdk-lib/aws-s3";
import { Schedule, ScheduleExpression } from "aws-cdk-lib/aws-scheduler";
import { LambdaInvoke } from "aws-cdk-lib/aws-scheduler-targets";
import type { ISecret } from "aws-cdk-lib/aws-secretsmanager";
import { Queue, QueueEncryption } from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import { REPO_ROOT, SHARED_LAMBDA_ENV, grantGetObjects, nodeFunction } from "./lambda.ts";
import { typstLayer } from "./typst-layer.ts";

export interface PipelineStackProps extends StackProps {
  table: ITableV2;
  artifactsBucket: IBucket;
  anthropicKeySecret: ISecret;
  /** The built Typst layer directory (`ensureTypstLayer()`); tests point this at a fixture. */
  typstLayerPath: string;
  /** How often discover runs (docs/pipeline.md#2-discover). */
  discoverEvery?: Duration;
}

const SERVICE_SRC = join(REPO_ROOT, "services/pipeline/src");

const IAM5_REASON =
  "The table's indexes (table/index/*), s3:GetObject (and for discover and tailor s3:PutObject* with s3:Abort* for multipart cleanup) on object keys under the config/ and jobs/ prefixes of the private bucket; no bucket listing.";

/** Limits from docs/pipeline.md. */
export const DISCOVER_TIMEOUT = Duration.minutes(5);
export const EVALUATE_TIMEOUT = Duration.minutes(3);
export const EVALUATE_MAX_CONCURRENCY = 3;
export const EVALUATE_MAX_RECEIVES = 3;
/** Four LLM steps, a possible regeneration and two renders: well under 15 minutes, but never cut short. */
export const TAILOR_TIMEOUT = Duration.minutes(15);
export const TAILOR_MAX_CONCURRENCY = 2;
/** A second receive covers a crash; a third attempt would only repeat the cost. */
export const TAILOR_MAX_RECEIVES = 2;
/** The lease sweeper (docs/pipeline.md#7-sweeper): one page of `submitting` rows per run. */
export const SWEEPER_TIMEOUT = Duration.minutes(1);
export const SWEEP_EVERY = Duration.minutes(15);

/**
 * Compute for the discover, evaluate and tailor stages and the lease sweeper: four Lambdas, the
 * evaluate and tailor queues with their DLQs, and the schedules. Stateless: destroy and redeploy
 * freely (docs/infrastructure.md#stacks).
 */
export class PipelineStack extends Stack {
  readonly evaluateQueue: Queue;
  readonly evaluateDlq: Queue;
  readonly tailorQueue: Queue;
  readonly tailorDlq: Queue;
  readonly discoverFunction: NodejsFunction;
  readonly evaluateFunction: NodejsFunction;
  readonly tailorFunction: NodejsFunction;
  readonly sweeperFunction: NodejsFunction;

  constructor(scope: Construct, id: string, props: PipelineStackProps) {
    super(scope, id, props);

    const evaluate = this.workQueue("Evaluate", EVALUATE_TIMEOUT, EVALUATE_MAX_RECEIVES);
    this.evaluateQueue = evaluate.queue;
    this.evaluateDlq = evaluate.dlq;
    const tailor = this.workQueue("Tailor", TAILOR_TIMEOUT, TAILOR_MAX_RECEIVES);
    this.tailorQueue = tailor.queue;
    this.tailorDlq = tailor.dlq;

    const shared = {
      ...SHARED_LAMBDA_ENV,
      TABLE_NAME: props.table.tableName,
      BUCKET_NAME: props.artifactsBucket.bucketName,
      POWERTOOLS_SERVICE_NAME: "pipeline",
    };

    this.discoverFunction = nodeFunction(this, "Discover", {
      entry: join(SERVICE_SRC, "discover.ts"),
      // Boards are reconciled as they arrive, but a few large ones in flight still hold hundreds
      // of MB of descriptions; 1024 MB ran out on the first full run (22k postings).
      memorySize: 2048,
      timeout: DISCOVER_TIMEOUT,
      environment: {
        ...shared,
        EVALUATE_QUEUE_URL: this.evaluateQueue.queueUrl,
        TAILOR_QUEUE_URL: this.tailorQueue.queueUrl,
      },
      iam5Reason: IAM5_REASON,
    });
    props.table.grantReadWriteData(this.discoverFunction);
    grantGetObjects(this.discoverFunction, props.artifactsBucket, ["config/*"]);
    props.artifactsBucket.grantPut(this.discoverFunction, "jobs/*");
    this.evaluateQueue.grantSendMessages(this.discoverFunction);
    // Discover is also the retry for tailoring: it re-enqueues stale `tailoring` applications.
    this.tailorQueue.grantSendMessages(this.discoverFunction);

    this.evaluateFunction = nodeFunction(this, "Evaluate", {
      entry: join(SERVICE_SRC, "evaluate.ts"),
      memorySize: 1024,
      timeout: EVALUATE_TIMEOUT,
      environment: {
        ...shared,
        ANTHROPIC_KEY_SECRET: props.anthropicKeySecret.secretArn,
        TAILOR_QUEUE_URL: this.tailorQueue.queueUrl,
      },
      iam5Reason: IAM5_REASON,
    });
    props.table.grantReadWriteData(this.evaluateFunction);
    grantGetObjects(this.evaluateFunction, props.artifactsBucket, ["config/*", "jobs/*"]);
    props.anthropicKeySecret.grantRead(this.evaluateFunction);
    this.tailorQueue.grantSendMessages(this.evaluateFunction);
    this.evaluateFunction.addEventSource(
      new SqsEventSource(this.evaluateQueue, {
        batchSize: 1,
        maxConcurrency: EVALUATE_MAX_CONCURRENCY,
        reportBatchItemFailures: true,
      }),
    );

    // Tailor: the LLM steps, the fidelity checks and the Typst renders for one application.
    this.tailorFunction = nodeFunction(this, "Tailor", {
      entry: join(SERVICE_SRC, "tailor.ts"),
      memorySize: 2048,
      timeout: TAILOR_TIMEOUT,
      environment: { ...shared, ANTHROPIC_KEY_SECRET: props.anthropicKeySecret.secretArn },
      layers: [typstLayer(this, props.typstLayerPath)],
      templates: true,
      iam5Reason: IAM5_REASON,
    });
    props.table.grantReadWriteData(this.tailorFunction);
    grantGetObjects(this.tailorFunction, props.artifactsBucket, ["config/*", "jobs/*"]);
    props.artifactsBucket.grantPut(this.tailorFunction, "jobs/*");
    props.anthropicKeySecret.grantRead(this.tailorFunction);
    this.tailorFunction.addEventSource(
      new SqsEventSource(this.tailorQueue, {
        batchSize: 1,
        maxConcurrency: TAILOR_MAX_CONCURRENCY,
        reportBatchItemFailures: true,
      }),
    );

    this.schedule("Discover", this.discoverFunction, {
      description: "job-agent: poll every target board",
      every: props.discoverEvery ?? Duration.hours(6),
    });

    // The sweeper: expired runner leases become needs_attention; the stale-runner signal.
    this.sweeperFunction = nodeFunction(this, "Sweeper", {
      entry: join(SERVICE_SRC, "sweeper.ts"),
      memorySize: 512,
      timeout: SWEEPER_TIMEOUT,
      // `createStore` needs a bucket name, but the sweeper never reads or writes objects: no S3 grant.
      environment: shared,
      iam5Reason:
        "The table's indexes (table/index/*) for the status queries; nothing on the bucket.",
    });
    props.table.grantReadWriteData(this.sweeperFunction);
    this.schedule("Sweeper", this.sweeperFunction, {
      description: "job-agent: give up expired runner leases",
      every: SWEEP_EVERY,
    });
  }

  /** A rate schedule with its own role, so the one wildcard it needs (function versions) is acknowledged on it alone. */
  private schedule(
    name: string,
    fn: NodejsFunction,
    options: { description: string; every: Duration },
  ): void {
    // Scheduler invokes asynchronously; without this Lambda would retry a failed run twice more.
    fn.configureAsyncInvoke({ retryAttempts: 0 });
    const role = new Role(this, `${name}SchedulerRole`, {
      assumedBy: new ServicePrincipal("scheduler.amazonaws.com"),
      description: `job-agent: lets EventBridge Scheduler invoke the ${name.toLowerCase()} function`,
    });
    new Schedule(this, `${name}Schedule`, {
      description: options.description,
      schedule: ScheduleExpression.rate(options.every),
      target: new LambdaInvoke(fn, {
        role,
        retryAttempts: 0,
        maxEventAge: Duration.minutes(15),
      }),
    });
    Validations.of(role).acknowledge({
      id: "AwsSolutions-IAM5",
      reason: `The scheduler role may invoke the ${name.toLowerCase()} function and its versions (<function arn>:*), nothing else.`,
    });
  }

  /** A work queue and its DLQ: SSE, SSL only, visibility 6x the consumer's timeout so a slow call never makes a message visible twice. */
  private workQueue(name: string, consumerTimeout: Duration, maxReceiveCount: number) {
    const dlq = new Queue(this, `${name}Dlq`, {
      encryption: QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      retentionPeriod: Duration.days(14),
    });
    Validations.of(dlq).acknowledge({
      id: "AwsSolutions-SQS3",
      reason: "This queue is the dead-letter queue.",
    });
    const queue = new Queue(this, `${name}Queue`, {
      encryption: QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      retentionPeriod: Duration.days(4),
      visibilityTimeout: Duration.seconds(consumerTimeout.toSeconds() * 6),
      deadLetterQueue: { queue: dlq, maxReceiveCount },
    });
    return { queue, dlq };
  }
}
