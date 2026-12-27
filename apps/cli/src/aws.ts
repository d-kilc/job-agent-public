import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";

/** The stack and output names the data stack exports (apps/infra/lib/data-stack.ts). */
export const DATA_STACK = "JobAgentData";
export const BUCKET_OUTPUT = "ArtifactsBucketName";
export const TABLE_OUTPUT = "TableName";

export const BUCKET_HELP =
  "No artifacts bucket. Pass --bucket, set JA_BUCKET in .env, or make sure AWS_PROFILE/AWS_REGION point at the account where JobAgentData is deployed.";
export const TABLE_HELP =
  "No table. Pass --table, set JA_TABLE in .env, or make sure AWS_PROFILE/AWS_REGION point at the account where JobAgentData is deployed.";

export type OutputLookup = (stackName: string, outputKey: string) => Promise<string | null>;

/** Reads one CloudFormation stack output; null when the stack or the output doesn't exist. */
export function cloudFormationOutput(client = new CloudFormationClient({})): OutputLookup {
  return async (stackName, outputKey) => {
    try {
      const out = await client.send(new DescribeStacksCommand({ StackName: stackName }));
      const value = out.Stacks?.[0]?.Outputs?.find((o) => o.OutputKey === outputKey)?.OutputValue;
      return value ?? null;
    } catch (error) {
      if (error instanceof Error && /does not exist/i.test(error.message)) return null;
      throw error;
    }
  };
}

async function resolveNamed(
  explicit: string | undefined,
  fromEnv: string | undefined,
  outputKey: string,
  lookup: OutputLookup,
  help: string,
): Promise<string> {
  const env = fromEnv?.trim();
  const value =
    explicit ??
    (env === undefined || env === "" ? undefined : env) ??
    (await lookup(DATA_STACK, outputKey));
  if (value === null || value === "") throw new Error(help);
  return value;
}

/** `--bucket`, then `JA_BUCKET`, then the deployed data stack's output. */
export function resolveBucket(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv,
  lookup: OutputLookup,
): Promise<string> {
  return resolveNamed(explicit, env.JA_BUCKET, BUCKET_OUTPUT, lookup, BUCKET_HELP);
}

/** `--table`, then `JA_TABLE`, then the deployed data stack's output. */
export function resolveTable(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv,
  lookup: OutputLookup,
): Promise<string> {
  return resolveNamed(explicit, env.JA_TABLE, TABLE_OUTPUT, lookup, TABLE_HELP);
}

export const AWS_HELP =
  "No AWS credentials. Set AWS_PROFILE (and AWS_REGION) in .env or the shell after `aws configure sso`, then `aws sso login`.";

/** Turns the SDK's missing-credentials error into one line of advice; everything else propagates. */
export async function withAwsHelp<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof Error && error.name === "CredentialsProviderError") {
      throw new Error(AWS_HELP, { cause: error });
    }
    throw error;
  }
}
