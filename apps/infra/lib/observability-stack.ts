import { join } from "node:path";
import { Annotations, Duration, Stack, type StackProps, Validations } from "aws-cdk-lib";
import { CfnBudget } from "aws-cdk-lib/aws-budgets";
import type { IHttpApi } from "aws-cdk-lib/aws-apigatewayv2";
import {
  Alarm,
  ComparisonOperator,
  Dashboard,
  GraphWidget,
  MathExpression,
  Metric,
  PeriodOverride,
  TreatMissingData,
  type IMetric,
} from "aws-cdk-lib/aws-cloudwatch";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import type { ITableV2 } from "aws-cdk-lib/aws-dynamodb";
import { Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import type { IFunction } from "aws-cdk-lib/aws-lambda";
import type { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import type { IBucket } from "aws-cdk-lib/aws-s3";
import { Schedule, ScheduleExpression } from "aws-cdk-lib/aws-scheduler";
import { LambdaInvoke } from "aws-cdk-lib/aws-scheduler-targets";
import { Topic } from "aws-cdk-lib/aws-sns";
import { EmailSubscription } from "aws-cdk-lib/aws-sns-subscriptions";
import type { IQueue } from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import { REPO_ROOT, SHARED_LAMBDA_ENV, nodeFunction } from "./lambda.ts";

export interface ObservabilityStackProps extends StackProps {
  /** `ALERT_EMAIL`; without it the topic has no subscriber and no AWS Budget is created. */
  alertEmail?: string;
  /** The digest function counts what is waiting for review in the table. */
  table: ITableV2;
  artifactsBucket: IBucket;
  /** The web app's URL, for the links in the daily digest. */
  webUrl?: string;
  /** When the daily digest goes out (UTC); default 13:00, morning in the Americas. */
  digestAtUtc?: { hour: number; minute: number };
  deadLetterQueues: { name: string; queue: IQueue }[];
  /** Work queues, shown on the dashboard. */
  queues?: { name: string; queue: IQueue }[];
  functions: { name: string; function: IFunction }[];
  /** The web app's HTTP API: a 5xx alarm and dashboard widgets. */
  httpApi?: IHttpApi;
  /** Monthly AWS spend thresholds in USD (docs/infrastructure.md#security-baseline). */
  budgetThresholdsUsd?: number[];
}

/** Metric names and dimensions published by services/pipeline (src/observability.ts). */
export const METRICS_NAMESPACE = "JobAgent";
const DIMENSIONS = { service: "pipeline" };
export const DIGEST_TIMEOUT = Duration.minutes(2);

/**
 * Where problems become emails: one SNS topic, alarms on the DLQs, Lambda errors, discovery
 * staleness, the LLM budget, expired runner leases and a stale runner, the daily digest of what
 * waits for review (same topic), plus an AWS Budget on the account's spend.
 */
export class ObservabilityStack extends Stack {
  readonly alertTopic: Topic;
  readonly digestFunction: NodejsFunction;
  readonly alarms: Alarm[] = [];

  constructor(scope: Construct, id: string, props: ObservabilityStackProps) {
    super(scope, id, props);

    this.alertTopic = new Topic(this, "Alerts", {
      enforceSSL: true,
      displayName: "job-agent alerts",
    });
    Validations.of(this.alertTopic).acknowledge({
      id: "AwsSolutions-SNS2",
      reason:
        "Alarm notifications carry resource names and counts, no personal data. CloudWatch alarms cannot publish to a topic encrypted with the AWS-managed SNS key, and a customer key costs more than the rest of the stack.",
    });
    if (props.alertEmail === undefined) {
      Annotations.of(this).addWarningV2(
        "job-agent:no-alert-email",
        "ALERT_EMAIL is not set: alarms fire but nobody is subscribed, and no AWS Budget is created.",
      );
    } else {
      this.alertTopic.addSubscription(new EmailSubscription(props.alertEmail));
    }

    for (const { name, queue } of props.deadLetterQueues) {
      this.alarm(`${name}DlqNotEmpty`, {
        metric: queue.metricApproximateNumberOfMessagesVisible({
          period: Duration.minutes(5),
          statistic: "Maximum",
        }),
        threshold: 1,
        comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        evaluationPeriods: 1,
        // SQS stops publishing for an idle queue; IGNORE holds the state instead of sending a false OK.
        treatMissingData: TreatMissingData.IGNORE,
        alarmDescription: `A ${name} message failed every retry and is in the DLQ: fix the cause, then re-drive it.`,
      });
    }

    // The digest: once a day, the counts of applications waiting for review, attention or the
    // runner, and open questions, emailed through the alert topic only when there is work.
    this.digestFunction = nodeFunction(this, "Digest", {
      entry: join(REPO_ROOT, "services/pipeline/src/digest.ts"),
      memorySize: 512,
      timeout: DIGEST_TIMEOUT,
      environment: {
        ...SHARED_LAMBDA_ENV,
        TABLE_NAME: props.table.tableName,
        // `createStore` needs a bucket name, but the digest never reads or writes objects: no S3 grant.
        BUCKET_NAME: props.artifactsBucket.bucketName,
        POWERTOOLS_SERVICE_NAME: "pipeline",
        ALERT_TOPIC_ARN: this.alertTopic.topicArn,
        ...(props.webUrl === undefined ? {} : { WEB_URL: props.webUrl }),
      },
      iam5Reason:
        "The table's indexes (table/index/*) for the status counts; nothing on the bucket.",
    });
    props.table.grantReadData(this.digestFunction);
    this.alertTopic.grantPublish(this.digestFunction);
    this.digestFunction.configureAsyncInvoke({ retryAttempts: 0 });
    const digestRole = new Role(this, "DigestSchedulerRole", {
      assumedBy: new ServicePrincipal("scheduler.amazonaws.com"),
      description: "job-agent: lets EventBridge Scheduler invoke the digest function",
    });
    const at = props.digestAtUtc ?? { hour: 13, minute: 0 };
    new Schedule(this, "DigestSchedule", {
      description: "job-agent: the daily review digest",
      schedule: ScheduleExpression.cron({ hour: String(at.hour), minute: String(at.minute) }),
      target: new LambdaInvoke(this.digestFunction, {
        role: digestRole,
        retryAttempts: 0,
        maxEventAge: Duration.hours(1),
      }),
    });
    Validations.of(digestRole).acknowledge({
      id: "AwsSolutions-IAM5",
      reason:
        "The scheduler role may invoke the digest function and its versions (<function arn>:*), nothing else.",
    });

    const functions = [...props.functions, { name: "Digest", function: this.digestFunction }];
    for (const { name, function: fn } of functions) {
      const period = Duration.minutes(15);
      this.alarm(`${name}ErrorRate`, {
        metric: new MathExpression({
          expression: "IF(invocations > 0, errors / invocations * 100, 0)",
          usingMetrics: {
            errors: fn.metricErrors({ period, statistic: "Sum" }),
            invocations: fn.metricInvocations({ period, statistic: "Sum" }),
          },
          label: `${name} error rate %`,
          period,
        }),
        threshold: 5,
        comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
        evaluationPeriods: 1,
        treatMissingData: TreatMissingData.NOT_BREACHING,
        alarmDescription: `More than 5% of ${name} invocations failed in 15 minutes.`,
      });
    }

    // The discover handler publishes DiscoverySucceeded=1 after every completed run. Fourteen
    // hourly periods without one (two missed 6-hour runs plus slack) means something is wrong.
    this.alarm("DiscoveryStale", {
      metric: new Metric({
        namespace: METRICS_NAMESPACE,
        metricName: "DiscoverySucceeded",
        dimensionsMap: { ...DIMENSIONS, stage: "discover" },
        statistic: "Sum",
        period: Duration.hours(1),
      }),
      threshold: 1,
      comparisonOperator: ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 14,
      datapointsToAlarm: 14,
      treatMissingData: TreatMissingData.BREACHING,
      alarmDescription: "No successful discovery run in 14 hours.",
    });

    // Published by evaluate and tailor after every call and every refusal to call (sparse): IGNORE
    // keeps the state between datapoints instead of flapping to OK every hour. The two stages share
    // one daily counter, so the alarms combine both dimension sets.
    const llmStages = ["evaluate", "tailor"] as const;
    const perStage = (metricName: string, statistic: string) =>
      Object.fromEntries(
        llmStages.map((stage) => [
          stage,
          new Metric({
            namespace: METRICS_NAMESPACE,
            metricName,
            dimensionsMap: { ...DIMENSIONS, stage },
            statistic,
            period: Duration.hours(1),
          }),
        ]),
      );
    this.alarm("LlmBudget80Percent", {
      metric: new MathExpression({
        expression: "MAX([evaluate, tailor])",
        usingMetrics: perStage("LlmBudgetUsedPercent", "Maximum"),
        label: "LLM budget used %",
        period: Duration.hours(1),
      }),
      threshold: 80,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.IGNORE,
      alarmDescription: "Today's LLM spend passed 80% of the daily budget.",
    });
    // Counted on every refusal to call, so it fires when scoring or tailoring actually stops (the
    // percent can sit just under 100 when the next estimated call would cross the line).
    this.alarm("LlmBudgetExhausted", {
      metric: new MathExpression({
        expression: "SUM([evaluate, tailor])",
        usingMetrics: perStage("LlmBudgetExhausted", "Sum"),
        label: "LLM budget refusals",
        period: Duration.hours(1),
      }),
      threshold: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.IGNORE,
      alarmDescription:
        "Today's LLM budget is spent: scoring and tailoring have stopped until tomorrow (UTC). Waiting jobs are re-enqueued by the next discover run.",
    });

    // The sweeper publishes these every 15 minutes (docs/runner.md#monitoring). A lease that ran
    // out means a submission attempt ended without a result: the owner must check the form.
    const sweeperMetric = (metricName: string, statistic: string, period: Duration) =>
      new Metric({
        namespace: METRICS_NAMESPACE,
        metricName,
        dimensionsMap: { ...DIMENSIONS, stage: "sweeper" },
        statistic,
        period,
      });
    this.alarm("LeaseExpired", {
      metric: sweeperMetric("LeasesExpired", "Sum", Duration.minutes(15)),
      threshold: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.NOT_BREACHING,
      alarmDescription:
        "A runner lease expired without a result: the application is in needs_attention; check whether the form was submitted before doing anything else.",
    });
    // Approved work has waited 48 hours without a runner heartbeat: the Mac is asleep, the launchd
    // job is gone, or the token was rotated without `ja-runner login`.
    this.alarm("RunnerStale", {
      metric: sweeperMetric("RunnerStale", "Maximum", Duration.hours(1)),
      threshold: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.NOT_BREACHING,
      alarmDescription:
        "Approved applications are waiting but the runner has not checked in for 48 hours: run `ja-runner status` on the Mac.",
    });

    // The API answers expected failures itself (4xx, 409); a 5xx means a bug or a dependency down.
    if (props.httpApi !== undefined) {
      this.alarm("ApiServerErrors", {
        metric: props.httpApi.metricServerError({ period: Duration.minutes(5), statistic: "Sum" }),
        threshold: 1,
        comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        evaluationPeriods: 1,
        treatMissingData: TreatMissingData.NOT_BREACHING,
        alarmDescription: "The web API returned a 5xx: check the api function's logs.",
      });
    }

    this.dashboard({ ...props, functions });

    const alertEmail = props.alertEmail;
    if (alertEmail !== undefined) {
      const thresholds = props.budgetThresholdsUsd ?? [25, 50];
      const limit = Math.max(...thresholds);
      new CfnBudget(this, "MonthlyCostBudget", {
        budget: {
          budgetName: "job-agent-monthly",
          budgetType: "COST",
          timeUnit: "MONTHLY",
          budgetLimit: { amount: limit, unit: "USD" },
        },
        notificationsWithSubscribers: thresholds.map((amount) => ({
          notification: {
            notificationType: "ACTUAL",
            comparisonOperator: "GREATER_THAN",
            threshold: amount,
            thresholdType: "ABSOLUTE_VALUE",
          },
          subscribers: [{ subscriptionType: "EMAIL", address: alertEmail }],
        })),
      });
    }
  }

  /** One screen for "is it working": funnel per day, LLM cost, queues, Lambda health, the API. */
  private dashboard(props: ObservabilityStackProps): void {
    const day = Duration.days(1);
    const stageMetric = (stage: string, metricName: string, statistic = "Sum") =>
      new Metric({
        namespace: METRICS_NAMESPACE,
        metricName,
        dimensionsMap: { ...DIMENSIONS, stage },
        statistic,
        period: day,
        label: metricName,
      });
    const graph = (title: string, left: IMetric[], right: IMetric[] = []) =>
      new GraphWidget({ title, left, right, width: 12, height: 6 });

    const dashboard = new Dashboard(this, "Dashboard", {
      dashboardName: "job-agent",
      defaultInterval: Duration.days(14),
      periodOverride: PeriodOverride.INHERIT,
    });
    dashboard.addWidgets(
      graph("Discovery per day", [
        stageMetric("discover", "JobsNew"),
        stageMetric("discover", "JobsClosed"),
        stageMetric("discover", "JobsEnqueued"),
        stageMetric("discover", "JobsPending", "Maximum"),
        stageMetric("discover", "CompaniesFailed"),
      ]),
      graph("Evaluate per day", [
        stageMetric("evaluate", "JobsFilteredOut"),
        stageMetric("evaluate", "JobsScored"),
        stageMetric("evaluate", "JobsNeedAttention"),
        stageMetric("evaluate", "LlmBudgetExhausted"),
      ]),
    );
    dashboard.addWidgets(
      graph("Tailor per day", [
        stageMetric("tailor", "ApplicationsReady"),
        stageMetric("tailor", "ApplicationsAutoApproved"),
        stageMetric("tailor", "JobsNeedAttention"),
        stageMetric("tailor", "OpenQuestions"),
        stageMetric("tailor", "FidelityRegenerations"),
        stageMetric("tailor", "LlmBudgetExhausted"),
      ]),
    );
    dashboard.addWidgets(
      graph(
        "Runner: approved waiting (max) and leases expired per day",
        [stageMetric("sweeper", "ApprovedWaiting", "Maximum")],
        [stageMetric("sweeper", "LeasesExpired"), stageMetric("sweeper", "RunnerStale", "Maximum")],
      ),
      graph(
        "LLM cost (USD per day) and budget used (%)",
        [stageMetric("evaluate", "LlmCostUsd"), stageMetric("tailor", "LlmCostUsd")],
        [
          stageMetric("evaluate", "LlmBudgetUsedPercent", "Maximum"),
          stageMetric("tailor", "LlmBudgetUsedPercent", "Maximum"),
        ],
      ),
    );
    dashboard.addWidgets(
      graph("Queues (messages visible)", [
        ...(props.queues ?? []).map(({ name, queue }) =>
          queue.metricApproximateNumberOfMessagesVisible({ label: name, statistic: "Maximum" }),
        ),
        ...props.deadLetterQueues.map(({ name, queue }) =>
          queue.metricApproximateNumberOfMessagesVisible({
            label: `${name} DLQ`,
            statistic: "Maximum",
          }),
        ),
      ]),
    );
    dashboard.addWidgets(
      graph(
        "Lambda errors (sum) and duration (p95, ms)",
        props.functions.map(({ name, function: fn }) =>
          fn.metricErrors({ label: `${name} errors`, statistic: "Sum" }),
        ),
        props.functions.map(({ name, function: fn }) =>
          fn.metricDuration({ label: `${name} p95`, statistic: "p95" }),
        ),
      ),
      ...(props.httpApi === undefined
        ? []
        : [
            graph(
              "API requests, 4xx, 5xx and latency (p95, ms)",
              [
                props.httpApi.metricCount({ label: "requests", statistic: "Sum" }),
                props.httpApi.metricClientError({ label: "4xx", statistic: "Sum" }),
                props.httpApi.metricServerError({ label: "5xx", statistic: "Sum" }),
              ],
              [props.httpApi.metricLatency({ label: "latency p95", statistic: "p95" })],
            ),
          ]),
    );
  }

  private alarm(id: string, props: ConstructorParameters<typeof Alarm>[2]): Alarm {
    const alarm = new Alarm(this, id, { ...props, alarmName: `job-agent-${id}` });
    alarm.addAlarmAction(new SnsAction(this.alertTopic));
    alarm.addOkAction(new SnsAction(this.alertTopic));
    this.alarms.push(alarm);
    return alarm;
  }
}
