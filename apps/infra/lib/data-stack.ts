import {
  Aws,
  CfnOutput,
  Duration,
  RemovalPolicy,
  SecretValue,
  Stack,
  type StackProps,
  Validations,
} from "aws-cdk-lib";
import { AttributeType, Billing, TableV2 } from "aws-cdk-lib/aws-dynamodb";
import { PolicyStatement, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from "aws-cdk-lib/aws-s3";
import { Secret } from "aws-cdk-lib/aws-secretsmanager";
import type { Construct } from "constructs";

/** The secret the evaluate Lambda reads the Claude API key from. Filled by hand (docs/infrastructure.md#deployment). */
export const ANTHROPIC_KEY_SECRET_NAME = "job-agent/anthropic-api-key";
/** The SHA-256 of the local runner's bearer token (docs/runner.md#authentication). Set by `ja-runner login`'s printed command. */
export const RUNNER_TOKEN_SECRET_NAME = "job-agent/runner-token-hash";
/** The value the secret is created with; the reader refuses it, so a forgotten key fails with a clear message. */
export const UNSET_SECRET_VALUE = "unset";
/** Runner evidence (screenshots, traces) under `attempts/` is kept this long (D-029). */
export const ATTEMPT_RETENTION = Duration.days(180);
/** Raw inbound email under `inbox/` is kept this long (docs/data-model.md#retention). */
export const INBOX_RETENTION = Duration.days(90);
/** Where SES puts each raw message (docs/data-model.md#s3-layout-artifacts-bucket). */
export const INBOX_RAW_PREFIX = "inbox/raw/";
/** Only one SES receipt rule set is active per region; the owner activates this one (owner-todo §7). */
export const INBOX_RULE_SET_NAME = "job-agent-inbox";
/** The one rule in it; named so the bucket policy can name it without a cross-stack reference. */
export const INBOX_RULE_NAME = "job-agent-jobs";

/**
 * Stateful resources, kept in their own stack so that compute stacks can be destroyed and
 * redeployed freely. Everything here is retained on stack deletion. Key design: docs/data-model.md.
 */
export class DataStack extends Stack {
  readonly table: TableV2;
  readonly artifactsBucket: Bucket;
  readonly anthropicKeySecret: Secret;
  readonly runnerTokenHashSecret: Secret;

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    // Single-table design: jobs, applications, events, answers and runner state.
    this.table = new TableV2(this, "Table", {
      partitionKey: { name: "pk", type: AttributeType.STRING },
      sortKey: { name: "sk", type: AttributeType.STRING },
      billing: Billing.onDemand(),
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
      timeToLiveAttribute: "ttl",
      globalSecondaryIndexes: [
        {
          indexName: "gsi1",
          partitionKey: { name: "gsi1pk", type: AttributeType.STRING },
          sortKey: { name: "gsi1sk", type: AttributeType.STRING },
        },
      ],
    });

    // Profile files, generated resumes and cover letters, form snapshots and submission screenshots.
    this.artifactsBucket = new Bucket(this, "Artifacts", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        { noncurrentVersionExpiration: Duration.days(90) },
        // Evidence is personal data: gone at 180 days, old versions a day later, not 90 (D-029).
        {
          prefix: "attempts/",
          expiration: ATTEMPT_RETENTION,
          noncurrentVersionExpiration: Duration.days(1),
        },
        { prefix: "attempts/", expiredObjectDeleteMarker: true },
        // Raw inbound mail is personal data too: 90 days, old versions a day later (D-032).
        {
          prefix: "inbox/",
          expiration: INBOX_RETENTION,
          noncurrentVersionExpiration: Duration.days(1),
        },
        { prefix: "inbox/", expiredObjectDeleteMarker: true },
      ],
    });

    // SES may write raw inbound mail under inbox/raw/, from this account's inbox rule only (D-032).
    // Owned here, not added by the inbox stack's S3 action, so a deploy without INBOX_DOMAIN can
    // never silently take the permission away from a live inbox.
    this.artifactsBucket.addToResourcePolicy(
      new PolicyStatement({
        sid: "SesInboxWrite",
        actions: ["s3:PutObject"],
        principals: [new ServicePrincipal("ses.amazonaws.com")],
        resources: [this.artifactsBucket.arnForObjects(`${INBOX_RAW_PREFIX}*`)],
        conditions: {
          StringEquals: { "aws:SourceAccount": Aws.ACCOUNT_ID },
          ArnLike: {
            "aws:SourceArn": `arn:${Aws.PARTITION}:ses:${Aws.REGION}:${Aws.ACCOUNT_ID}:receipt-rule-set/${INBOX_RULE_SET_NAME}:receipt-rule/${INBOX_RULE_NAME}`,
          },
        },
      }),
    );

    Validations.of(this.artifactsBucket).acknowledge({
      id: "AwsSolutions-S1",
      reason:
        "Single-user private bucket. CloudTrail covers API auditing; server access logs would need a second bucket for little value.",
    });

    // Created as "unset"; the owner stores the real key with put-secret-value. Lambdas read it at
    // cold start (never through environment variables) and refuse the sentinel.
    this.anthropicKeySecret = new Secret(this, "AnthropicApiKey", {
      secretName: ANTHROPIC_KEY_SECRET_NAME,
      description: "Claude API key for the job-agent pipeline. Set by hand; rotated by hand.",
      secretStringValue: SecretValue.unsafePlainText(UNSET_SECRET_VALUE),
      removalPolicy: RemovalPolicy.RETAIN,
    });
    Validations.of(this.anthropicKeySecret).acknowledge({
      id: "AwsSolutions-SMG4",
      reason:
        "Anthropic keys have no rotation API; the runbook rotates by hand (docs/infrastructure.md#runbooks).",
    });

    // The runner authenticates with a bearer token it keeps in the macOS Keychain; the cloud holds
    // only its hash, compared by the runner authorizer. Created "unset", which refuses every token.
    this.runnerTokenHashSecret = new Secret(this, "RunnerTokenHash", {
      secretName: RUNNER_TOKEN_SECRET_NAME,
      description:
        "SHA-256 of the job-agent runner's bearer token. Set from `ja-runner login`; rotate by running it again.",
      secretStringValue: SecretValue.unsafePlainText(UNSET_SECRET_VALUE),
      removalPolicy: RemovalPolicy.RETAIN,
    });
    Validations.of(this.runnerTokenHashSecret).acknowledge({
      id: "AwsSolutions-SMG4",
      reason:
        "The token lives in the owner's Keychain; rotation means running `ja-runner login` again, which prints the new hash to store.",
    });

    new CfnOutput(this, "TableName", { value: this.table.tableName });
    new CfnOutput(this, "ArtifactsBucketName", { value: this.artifactsBucket.bucketName });
  }
}
