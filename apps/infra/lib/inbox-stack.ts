import { join } from "node:path";
import { Annotations, CfnOutput, Duration, Stack, type StackProps, Validations } from "aws-cdk-lib";
import {
  Alarm,
  ComparisonOperator,
  MathExpression,
  TreatMissingData,
} from "aws-cdk-lib/aws-cloudwatch";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import type { ITableV2 } from "aws-cdk-lib/aws-dynamodb";
import { SqsDestination } from "aws-cdk-lib/aws-lambda-destinations";
import type { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import { Bucket, type IBucket } from "aws-cdk-lib/aws-s3";
import { EmailIdentity, Identity, ReceiptRuleSet, TlsPolicy } from "aws-cdk-lib/aws-ses";
import {
  Lambda as LambdaAction,
  LambdaInvocationType,
  S3 as S3Action,
} from "aws-cdk-lib/aws-ses-actions";
import type { ISecret } from "aws-cdk-lib/aws-secretsmanager";
import type { ITopic } from "aws-cdk-lib/aws-sns";
import { Queue, QueueEncryption } from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import { INBOX_RAW_PREFIX, INBOX_RULE_NAME, INBOX_RULE_SET_NAME } from "./data-stack.ts";
import { REPO_ROOT, SHARED_LAMBDA_ENV, grantGetObjects, nodeFunction } from "./lambda.ts";

export interface InboxStackProps extends StackProps {
  table: ITableV2;
  /** The artifacts bucket; SES writes raw mail under `inbox/raw/` (D-032). */
  artifactsBucket: IBucket;
  anthropicKeySecret: ISecret;
  /** The alert topic, for interview alerts and this stack's alarms. */
  alertTopic: ITopic;
  webUrl?: string;
  /** The subdomain whose MX points at SES (`INBOX_DOMAIN`, e.g. in.example.com). */
  inboxDomain: string;
  /** Your mailbox, whose forwarding filter relays job mail (`INBOX_FORWARDER`). */
  forwarder: string;
}

/** The address the forwarding filter sends to: `jobs@<inboxDomain>`. */
export const INBOX_LOCAL_PART = "jobs";
export const INBOX_TIMEOUT = Duration.minutes(2);

/**
 * Inbound email (docs/email.md, D-032): the domain identity, a receipt rule set whose one rule
 * spam- and virus-scans mail to `jobs@<domain>`, stores it under `inbox/raw/` and invokes the
 * inbox Lambda, plus the Lambda's failure queue and alarms. Created only when `INBOX_DOMAIN` is set.
 * Built after the observability stack, so its alarms live here (the alert topic is an input).
 */
export class InboxStack extends Stack {
  readonly inboxFunction: NodejsFunction;
  readonly failureQueue: Queue;
  readonly alarms: Alarm[] = [];

  constructor(scope: Construct, id: string, props: InboxStackProps) {
    super(scope, id, props);
    const recipient = `${INBOX_LOCAL_PART}@${props.inboxDomain}`;

    // DKIM CNAMEs (output below) verify the domain; SES receiving needs a verified identity.
    const identity = new EmailIdentity(this, "Domain", {
      identity: Identity.domain(props.inboxDomain),
    });

    this.failureQueue = new Queue(this, "InboxFailures", {
      encryption: QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      // Failed events carry mail headers (sender, subject): a week is enough for a re-drive.
      retentionPeriod: Duration.days(7),
    });
    Validations.of(this.failureQueue).acknowledge({
      id: "AwsSolutions-SQS3",
      reason: "This queue is the inbox function's on-failure destination (its dead-letter queue).",
    });

    this.inboxFunction = nodeFunction(this, "Inbox", {
      entry: join(REPO_ROOT, "services/inbox/src/handler.ts"),
      memorySize: 512,
      timeout: INBOX_TIMEOUT,
      environment: {
        ...SHARED_LAMBDA_ENV,
        POWERTOOLS_SERVICE_NAME: "inbox",
        TABLE_NAME: props.table.tableName,
        BUCKET_NAME: props.artifactsBucket.bucketName,
        ANTHROPIC_KEY_SECRET: props.anthropicKeySecret.secretArn,
        ALERT_TOPIC_ARN: props.alertTopic.topicArn,
        INBOX_FORWARDER: props.forwarder,
        ...(props.webUrl === undefined ? {} : { WEB_URL: props.webUrl }),
      },
      iam5Reason:
        "The table's indexes (table/index/*); s3:GetObject on object keys under inbox/raw/ and config/ of the private bucket; no bucket listing.",
    });
    props.table.grantReadWriteData(this.inboxFunction);
    grantGetObjects(this.inboxFunction, props.artifactsBucket, [
      `${INBOX_RAW_PREFIX}*`,
      "config/*",
    ]);
    props.anthropicKeySecret.grantRead(this.inboxFunction);
    props.alertTopic.grantPublish(this.inboxFunction);
    // Processing is idempotent (message id), so two retries are safe; then the event is parked.
    this.inboxFunction.configureAsyncInvoke({
      retryAttempts: 2,
      maxEventAge: Duration.hours(6),
      onFailure: new SqsDestination(this.failureQueue),
    });

    const ruleSet = new ReceiptRuleSet(this, "RuleSet", {
      receiptRuleSetName: INBOX_RULE_SET_NAME,
    });
    // The bucket grant lives in the data stack (scoped to this rule's ARN); an imported reference
    // keeps the S3 action from adding a second, account-wide statement from here.
    const rawBucket = Bucket.fromBucketName(this, "ArtifactsRef", props.artifactsBucket.bucketName);
    const rule = ruleSet.addRule("Jobs", {
      receiptRuleName: INBOX_RULE_NAME,
      recipients: [recipient],
      scanEnabled: true,
      tlsPolicy: TlsPolicy.REQUIRE,
      // In order: the raw message lands in S3, then the function reads it by message id.
      actions: [
        new S3Action({ bucket: rawBucket, objectKeyPrefix: INBOX_RAW_PREFIX }),
        new LambdaAction({
          function: this.inboxFunction,
          invocationType: LambdaInvocationType.EVENT,
        }),
      ],
    });
    Annotations.of(rule).acknowledgeWarning(
      "@aws-cdk/s3:AddBucketPermissions",
      "JobAgentData's bucket policy grants SES PutObject on inbox/raw/* for this rule's ARN (SesInboxWrite).",
    );

    this.alarm("InboxFailuresNotEmpty", props.alertTopic, {
      metric: this.failureQueue.metricApproximateNumberOfMessagesVisible({
        period: Duration.minutes(5),
        statistic: "Maximum",
      }),
      threshold: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.IGNORE,
      alarmDescription:
        "An inbound email failed every retry: check the inbox function's logs (by message id), fix, then re-drive.",
    });
    const period = Duration.minutes(15);
    this.alarm("InboxErrorRate", props.alertTopic, {
      metric: new MathExpression({
        expression: "IF(invocations > 0, errors / invocations * 100, 0)",
        usingMetrics: {
          errors: this.inboxFunction.metricErrors({ period, statistic: "Sum" }),
          invocations: this.inboxFunction.metricInvocations({ period, statistic: "Sum" }),
        },
        label: "Inbox error rate %",
        period,
      }),
      threshold: 5,
      comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.NOT_BREACHING,
      alarmDescription: "More than 5% of Inbox invocations failed in 15 minutes.",
    });

    new CfnOutput(this, "InboxAddress", {
      value: recipient,
      description: "Forward job mail here (your mailbox's filter); see docs/owner-todo.md §7",
    });
    new CfnOutput(this, "InboxMxRecord", {
      value: `${props.inboxDomain} MX 10 inbound-smtp.${this.region}.amazonaws.com`,
      description: "The MX record to add at your DNS host",
    });
    identity.dkimRecords.forEach((record, index) => {
      new CfnOutput(this, `InboxDkimRecord${String(index + 1)}`, {
        value: `${record.name} CNAME ${record.value}`,
        description: "A DKIM CNAME that verifies the domain in SES",
      });
    });
    new CfnOutput(this, "InboxRuleSetName", {
      value: INBOX_RULE_SET_NAME,
      description: "Activate once: aws ses set-active-receipt-rule-set --rule-set-name <this>",
    });
  }

  private alarm(id: string, topic: ITopic, props: ConstructorParameters<typeof Alarm>[2]): Alarm {
    const alarm = new Alarm(this, id, { ...props, alarmName: `job-agent-${id}` });
    alarm.addAlarmAction(new SnsAction(topic));
    alarm.addOkAction(new SnsAction(topic));
    this.alarms.push(alarm);
    return alarm;
  }
}
