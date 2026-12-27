import { join } from "node:path";
import { RemovalPolicy, Validations } from "aws-cdk-lib";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { Architecture, Runtime } from "aws-cdk-lib/aws-lambda";
import {
  NodejsFunction,
  OutputFormat,
  type ICommandHooks,
  type NodejsFunctionProps,
} from "aws-cdk-lib/aws-lambda-nodejs";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import type { IBucket } from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";

export const REPO_ROOT = join(import.meta.dirname, "../../..");

export const SHARED_LAMBDA_ENV = {
  POWERTOOLS_METRICS_NAMESPACE: "JobAgent",
  POWERTOOLS_LOG_LEVEL: "INFO",
  NODE_OPTIONS: "--enable-source-maps",
};

/** Where `templateHooks` puts the Typst templates inside the function's code (`/var/task`). */
export const BUNDLED_TEMPLATES_DIR = "/var/task/templates";

/** Copies the Typst templates next to the bundle, since esbuild only follows imports. */
const templateHooks: ICommandHooks = {
  beforeInstall: () => [],
  beforeBundling: () => [],
  afterBundling: (inputDir, outputDir) => [
    `cp -R "${join(inputDir, "packages/documents/templates")}" "${join(outputDir, "templates")}"`,
  ],
};

/**
 * One Lambda the project's way (docs/infrastructure.md#conventions): Node.js 26 on arm64, an ESM
 * bundle with everything inside it, source maps, a 30-day log group, explicit memory and timeout.
 * `iam5Reason` documents the wildcards the function's own policy needs (table indexes, key prefixes).
 */
export function nodeFunction(
  scope: Construct,
  name: string,
  options: Pick<
    NodejsFunctionProps,
    "entry" | "memorySize" | "timeout" | "environment" | "layers" | "reservedConcurrentExecutions"
  > & {
    iam5Reason: string;
    /** Copy `packages/documents/templates` into the bundle and point `JA_TEMPLATES_DIR` at it. */
    templates?: boolean;
  },
): NodejsFunction {
  const { iam5Reason, templates = false, ...fnOptions } = options;
  const fn = new NodejsFunction(scope, name, {
    ...fnOptions,
    environment: templates
      ? { ...fnOptions.environment, JA_TEMPLATES_DIR: BUNDLED_TEMPLATES_DIR }
      : fnOptions.environment,
    handler: "handler",
    runtime: Runtime.NODEJS_26_X,
    architecture: Architecture.ARM_64,
    logGroup: new LogGroup(scope, `${name}Logs`, {
      retention: RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    }),
    projectRoot: REPO_ROOT,
    depsLockFilePath: join(REPO_ROOT, "pnpm-lock.yaml"),
    bundling: {
      format: OutputFormat.ESM,
      target: "node26",
      sourceMap: true,
      minify: true,
      mainFields: ["module", "main"],
      // Bundle everything, the AWS SDK included, so the deployed versions are the tested ones.
      externalModules: [],
      banner:
        "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
      commandHooks: templates ? templateHooks : undefined,
    },
  });
  Validations.of(fn).acknowledge({
    id: "AwsSolutions-IAM4",
    reason:
      "AWSLambdaBasicExecutionRole only allows writing CloudWatch Logs; the function has no other managed policy.",
  });
  Validations.of(fn).acknowledge({ id: "AwsSolutions-IAM5", reason: iam5Reason });
  return fn;
}

/** `s3:GetObject` on the given prefixes only: `bucket.grantRead` would also allow listing the whole bucket. */
export function grantGetObjects(fn: NodejsFunction, bucket: IBucket, prefixes: string[]): void {
  fn.addToRolePolicy(
    new PolicyStatement({
      actions: ["s3:GetObject"],
      resources: prefixes.map((prefix) => bucket.arnForObjects(prefix)),
    }),
  );
}
