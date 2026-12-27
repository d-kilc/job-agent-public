import { existsSync } from "node:fs";
import { join } from "node:path";
import { Annotations, App, Tags, Validations } from "aws-cdk-lib";
import { AwsSolutionsChecks } from "cdk-nag";
import { REPO_ROOT } from "../lib/lambda.ts";
import { createStacks } from "../lib/stacks.ts";
import { ensureTypstLayer } from "../lib/typst-layer.ts";

// `.env` (gitignored) can hold ALERT_EMAIL, INBOX_DOMAIN and INBOX_FORWARDER, so a deploy keeps
// them without exporting each time. Variables already set in the shell win.
const envFile = join(REPO_ROOT, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const app = new App();

// One region by design (docs/infrastructure.md): SES inbound and every service used live there.
// Pinned so a profile with another default region can never create the stateful stacks elsewhere.
const REGION = "us-east-1";
const account = process.env.CDK_DEFAULT_ACCOUNT;
const profileRegion = process.env.CDK_DEFAULT_REGION;
if (profileRegion !== undefined && profileRegion !== "" && profileRegion !== REGION) {
  throw new Error(
    `This app deploys only to ${REGION}, but the AWS profile resolves to ${profileRegion}. Set AWS_REGION=${REGION}.`,
  );
}
const alertEmail = process.env.ALERT_EMAIL?.trim();
const inboxDomain = process.env.INBOX_DOMAIN?.trim() ?? "";
const inboxForwarder = process.env.INBOX_FORWARDER?.trim() ?? "";
if (inboxDomain === "" || inboxForwarder === "") {
  Annotations.of(app).addWarningV2(
    "job-agent:no-inbox",
    "INBOX_DOMAIN and INBOX_FORWARDER are not both set: no JobAgentInbox stack (docs/owner-todo.md §7).",
  );
}
createStacks(
  app,
  { env: { account, region: REGION } },
  {
    alertEmail: alertEmail === undefined || alertEmail === "" ? undefined : alertEmail,
    // `pnpm build` first: the web stack deploys this directory and refuses to synthesize without it.
    webDistPath: join(REPO_ROOT, "apps/web/dist"),
    // Downloads the pinned Typst release (checksum verified) into .local/layers/typst once.
    typstLayerPath: ensureTypstLayer(),
    inbox:
      inboxDomain === "" || inboxForwarder === ""
        ? undefined
        : { domain: inboxDomain, forwarder: inboxForwarder },
  },
);

Tags.of(app).add("project", "job-agent");
// cdk-nag fails synth on AWS security best-practice violations. Fix the resource, or acknowledge
// the rule on that construct with Validations.of(construct).acknowledge({ id, reason }).
Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }));
