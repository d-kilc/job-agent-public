import { join } from "node:path";
import { App, Validations } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { AwsSolutionsChecks } from "cdk-nag";
import { describe, expect, it } from "vitest";
import { createStacks } from "../lib/stacks.ts";
import { contentSecurityPolicy } from "../lib/web-stack.ts";

const WEB_DIST = join(import.meta.dirname, "__fixtures__/web-dist");
const TYPST_LAYER = join(import.meta.dirname, "__fixtures__/typst-layer");

/** Lambda code is not bundled in tests (esbuild runs at synth); the assertions are about wiring. */
function app(alertEmail?: string, inbox = true) {
  const instance = new App({ context: { "aws:cdk:bundling-stacks": [] } });
  const stacks = createStacks(
    instance,
    {},
    {
      alertEmail,
      webDistPath: WEB_DIST,
      typstLayerPath: TYPST_LAYER,
      inbox: inbox ? { domain: "in.example.com", forwarder: "alex@example.com" } : undefined,
    },
  );
  Validations.of(instance).addPlugins(new AwsSolutionsChecks(instance));
  return { app: instance, ...stacks };
}

const {
  app: withEmail,
  data,
  auth,
  pipeline,
  web,
  observability,
  inbox,
} = app("alerts@example.com");

interface Statement {
  Action: unknown;
  Resource: unknown;
  Effect: string;
}
/** Statements of our own policies: the CDK-provided bucket-deployment helper's are acknowledged, not ours. */
function statementsOf(template: Template): Statement[] {
  return Object.entries(template.findResources("AWS::IAM::Policy"))
    .filter(([id]) => !id.includes("CDKBucketDeployment"))
    .flatMap(
      ([, policy]) =>
        (policy as { Properties: { PolicyDocument: { Statement: Statement[] } } }).Properties
          .PolicyDocument.Statement,
    );
}
const flatten = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);

/** No bare `*` action or resource, and nothing that lists the bucket. */
function expectLeastPrivilege(template: Template): void {
  for (const statement of statementsOf(template)) {
    expect(flatten(statement.Resource)).not.toContain("*");
    const actions = flatten(statement.Action);
    expect(actions).not.toContain("*");
    expect(actions.some((a) => typeof a === "string" && a.startsWith("s3:List"))).toBe(false);
  }
}

describe("cdk-nag", () => {
  it("passes the AwsSolutions pack (synth throws ValidationFailed on any unacknowledged rule)", () => {
    expect(() => withEmail.synth()).not.toThrow();
  });

  it("passes without an alert email too", () => {
    expect(() => app().app.synth()).not.toThrow();
  });

  it("passes without the inbox, which is then not created", () => {
    const bare = app("alerts@example.com", false);
    expect(bare.inbox).toBeNull();
    expect(() => bare.app.synth()).not.toThrow();
  });
});

describe("data stack", () => {
  const template = Template.fromStack(data);

  it("retains the table with point-in-time recovery and deletion protection", () => {
    template.hasResource("AWS::DynamoDB::GlobalTable", {
      DeletionPolicy: "Retain",
      Properties: Match.objectLike({
        Replicas: [
          Match.objectLike({
            PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
            DeletionProtectionEnabled: true,
          }),
        ],
      }),
    });
  });

  it("keeps the artifacts bucket private, encrypted and versioned", () => {
    template.hasResource("AWS::S3::Bucket", {
      DeletionPolicy: "Retain",
      Properties: Match.objectLike({
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: true,
          BlockPublicPolicy: true,
          IgnorePublicAcls: true,
          RestrictPublicBuckets: true,
        },
        VersioningConfiguration: { Status: "Enabled" },
      }),
    });
  });

  it("creates the retained Anthropic key and runner token hash secrets, unset, and exports the names the CLI needs", () => {
    for (const name of ["job-agent/anthropic-api-key", "job-agent/runner-token-hash"]) {
      template.hasResource("AWS::SecretsManager::Secret", {
        DeletionPolicy: "Retain",
        Properties: Match.objectLike({ Name: name, SecretString: "unset" }),
      });
    }
    template.resourceCountIs("AWS::SecretsManager::Secret", 2);
    template.hasOutput("ArtifactsBucketName", {});
    template.hasOutput("TableName", {});
  });

  it("expires runner evidence under attempts/ after 180 days and old versions after 90", () => {
    template.hasResourceProperties("AWS::S3::Bucket", {
      LifecycleConfiguration: {
        Rules: Match.arrayWith([
          Match.objectLike({ NoncurrentVersionExpiration: { NoncurrentDays: 90 } }),
          Match.objectLike({
            Prefix: "attempts/",
            ExpirationInDays: 180,
            NoncurrentVersionExpiration: { NoncurrentDays: 1 },
            Status: "Enabled",
          }),
          Match.objectLike({
            Prefix: "attempts/",
            ExpiredObjectDeleteMarker: true,
            Status: "Enabled",
          }),
          Match.objectLike({
            Prefix: "inbox/",
            ExpirationInDays: 90,
            NoncurrentVersionExpiration: { NoncurrentDays: 1 },
            Status: "Enabled",
          }),
        ]),
      },
    });
  });

  it("lets SES write raw mail under inbox/raw/ from this account's inbox rule only, inbox stack or not", () => {
    const bare = Template.fromStack(app("alerts@example.com", false).data);
    for (const t of [template, bare]) {
      const statements = Object.values(t.findResources("AWS::S3::BucketPolicy")).flatMap(
        (p) =>
          (p as { Properties: { PolicyDocument: { Statement: { Sid?: string }[] } } }).Properties
            .PolicyDocument.Statement,
      );
      // Exactly one SES statement: the inbox stack must not add an account-wide second one.
      expect(
        statements.filter((st) => JSON.stringify(st).includes("ses.amazonaws.com")),
      ).toHaveLength(1);
    }
    template.hasResourceProperties("AWS::S3::BucketPolicy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: "SesInboxWrite",
            Action: "s3:PutObject",
            Principal: { Service: "ses.amazonaws.com" },
            Condition: {
              StringEquals: { "aws:SourceAccount": { Ref: "AWS::AccountId" } },
              ArnLike: { "aws:SourceArn": Match.anyValue() },
            },
            Resource: Match.objectLike({
              "Fn::Join": Match.arrayWith([Match.arrayWith(["/inbox/raw/*"])]),
            }),
          }),
        ]),
      },
    });
  });
});

describe("inbox stack", () => {
  if (inbox === null) throw new Error("the test app creates the inbox stack");
  const template = Template.fromStack(inbox);

  it("scans, stores and then invokes the function for jobs@ the inbox domain, TLS required", () => {
    template.hasResourceProperties("AWS::SES::ReceiptRuleSet", { RuleSetName: "job-agent-inbox" });
    template.hasResourceProperties("AWS::SES::ReceiptRule", {
      Rule: Match.objectLike({
        Name: "job-agent-jobs",
        Enabled: true,
        Recipients: ["jobs@in.example.com"],
        ScanEnabled: true,
        TlsPolicy: "Require",
        Actions: [
          { S3Action: Match.objectLike({ ObjectKeyPrefix: "inbox/raw/" }) },
          { LambdaAction: Match.objectLike({ InvocationType: "Event" }) },
        ],
      }),
    });
    template.hasResourceProperties("AWS::SES::EmailIdentity", { EmailIdentity: "in.example.com" });
  });

  it("lets only SES from this account invoke the function", () => {
    template.hasResourceProperties("AWS::Lambda::Permission", {
      Principal: "ses.amazonaws.com",
      SourceAccount: { Ref: "AWS::AccountId" },
    });
  });

  it("names the forwarder and the secret, reads only inbox/raw/ and config/, and parks failures", () => {
    template.hasResourceProperties("AWS::Lambda::Function", {
      Runtime: "nodejs26.x",
      Architectures: ["arm64"],
      Environment: {
        Variables: Match.objectLike({
          INBOX_FORWARDER: "alex@example.com",
          ANTHROPIC_KEY_SECRET: Match.anyValue(),
          ALERT_TOPIC_ARN: Match.anyValue(),
        }),
      },
    });
    template.hasResourceProperties("AWS::Lambda::EventInvokeConfig", {
      MaximumRetryAttempts: 2,
      DestinationConfig: { OnFailure: { Destination: Match.anyValue() } },
    });
    const gets = statementsOf(template).filter((s) => flatten(s.Action).includes("s3:GetObject"));
    expect(JSON.stringify(gets)).toContain("/inbox/raw/*");
    expect(JSON.stringify(gets)).toContain("/config/*");
    expect(JSON.stringify(gets)).not.toContain("/jobs/*");
    expect(
      statementsOf(template).some((s) =>
        flatten(s.Action).some((a) => typeof a === "string" && a.startsWith("s3:Put")),
      ),
    ).toBe(false);
  });

  it("grants nothing with a bare * action or resource, and never lists the bucket", () => {
    expectLeastPrivilege(template);
  });

  it("alarms on parked failures and the error rate through the alert topic", () => {
    template.resourceCountIs("AWS::CloudWatch::Alarm", 2);
    template.hasResourceProperties("AWS::CloudWatch::Alarm", {
      AlarmName: "job-agent-InboxFailuresNotEmpty",
    });
  });

  it("outputs the records the owner adds at the DNS host", () => {
    const outputs = Object.keys(template.findOutputs("*"));
    expect(outputs).toEqual(
      expect.arrayContaining([
        "InboxAddress",
        "InboxMxRecord",
        "InboxDkimRecord1",
        "InboxDkimRecord2",
        "InboxDkimRecord3",
        "InboxRuleSetName",
      ]),
    );
  });
});

describe("auth stack", () => {
  const template = Template.fromStack(auth);

  it("is invite-only with TOTP MFA required", () => {
    template.hasResourceProperties("AWS::Cognito::UserPool", {
      AdminCreateUserConfig: Match.objectLike({ AllowAdminCreateUserOnly: true }),
      MfaConfiguration: "ON",
      EnabledMfas: ["SOFTWARE_TOKEN_MFA"],
    });
  });

  it("hosts the managed login page on a Cognito domain", () => {
    template.hasResourceProperties("AWS::Cognito::UserPoolDomain", {
      ManagedLoginVersion: 2,
      Domain: Match.anyValue(),
    });
  });
});

describe("pipeline stack", () => {
  const template = Template.fromStack(pipeline);

  it("runs the four functions on Node.js 26, arm64, with source maps and 30-day logs", () => {
    template.resourceCountIs("AWS::Lambda::Function", 4);
    template.allResourcesProperties("AWS::Lambda::Function", {
      Runtime: "nodejs26.x",
      Architectures: ["arm64"],
      Environment: { Variables: Match.objectLike({ NODE_OPTIONS: "--enable-source-maps" }) },
    });
    template.allResourcesProperties("AWS::Logs::LogGroup", { RetentionInDays: 30 });
  });

  it("gives the evaluate queue a DLQ after three receives and a visibility timeout of 6x the function timeout", () => {
    template.resourceCountIs("AWS::SQS::Queue", 4);
    template.hasResourceProperties("AWS::SQS::Queue", {
      VisibilityTimeout: 3 * 60 * 6,
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }),
      SqsManagedSseEnabled: true,
    });
    template.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
      BatchSize: 1,
      ScalingConfig: { MaximumConcurrency: 3 },
      FunctionResponseTypes: ["ReportBatchItemFailures"],
    });
  });

  it("gives the tailor queue a DLQ after two receives, and the tailor function 15 minutes, 2 GB, the Typst layer and the templates", () => {
    template.hasResourceProperties("AWS::SQS::Queue", {
      VisibilityTimeout: 15 * 60 * 6,
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 2 }),
      SqsManagedSseEnabled: true,
    });
    template.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
      BatchSize: 1,
      ScalingConfig: { MaximumConcurrency: 2 },
    });
    template.hasResourceProperties("AWS::Lambda::LayerVersion", {
      CompatibleArchitectures: ["arm64"],
      Description: Match.stringLikeRegexp("^Typst 0\\.15\\.1 "),
    });
    template.hasResourceProperties("AWS::Lambda::Function", {
      Timeout: 15 * 60,
      MemorySize: 2048,
      Layers: [{ Ref: Match.stringLikeRegexp("TypstLayer") }],
      Environment: {
        Variables: Match.objectLike({
          JA_TEMPLATES_DIR: "/var/task/templates",
          ANTHROPIC_KEY_SECRET: Match.anyValue(),
        }),
      },
    });
  });

  it("lets discover and evaluate enqueue tailoring", () => {
    const sends = statementsOf(template).filter((st) =>
      flatten(st.Action).includes("sqs:SendMessage"),
    );
    // discover: evaluate + tailor queues; evaluate: tailor queue.
    expect(sends).toHaveLength(3);
    const functions = Object.values(template.findResources("AWS::Lambda::Function")) as {
      Properties: { Environment: { Variables: Record<string, unknown> } };
    }[];
    const withTailorQueue = functions.filter(
      (fn) => "TAILOR_QUEUE_URL" in fn.Properties.Environment.Variables,
    );
    expect(withTailorQueue).toHaveLength(2);
  });

  it("schedules discovery every 6 hours and the lease sweeper every 15 minutes, with table access only", () => {
    template.hasResourceProperties("AWS::Scheduler::Schedule", {
      ScheduleExpression: "rate(6 hours)",
      State: "ENABLED",
    });
    template.hasResourceProperties("AWS::Scheduler::Schedule", {
      ScheduleExpression: "rate(15 minutes)",
      State: "ENABLED",
    });
    template.resourceCountIs("AWS::Scheduler::Schedule", 2);
    const sweeperPolicy = Object.entries(template.findResources("AWS::IAM::Policy")).find(([id]) =>
      id.startsWith("Sweeper"),
    );
    if (sweeperPolicy === undefined) throw new Error("no sweeper policy");
    const actions = (
      sweeperPolicy[1] as { Properties: { PolicyDocument: { Statement: Statement[] } } }
    ).Properties.PolicyDocument.Statement.flatMap((st) => flatten(st.Action));
    expect(actions.some((a) => typeof a === "string" && a.startsWith("s3:"))).toBe(false);
    expect(actions.some((a) => typeof a === "string" && a.startsWith("dynamodb:"))).toBe(true);
  });

  it("names the secret to the evaluate function, never the key itself", () => {
    const functions = Object.values(template.findResources("AWS::Lambda::Function")) as {
      Properties: { Environment: { Variables: Record<string, unknown> } };
    }[];
    const envs = functions.map((fn) => fn.Properties.Environment.Variables);
    expect(envs.some((env) => "ANTHROPIC_KEY_SECRET" in env)).toBe(true);
    for (const env of envs) {
      expect(Object.keys(env)).not.toContain("ANTHROPIC_API_KEY");
      expect(JSON.stringify(env)).not.toMatch(/sk-ant|SecretString/);
    }
  });

  it("grants nothing with a bare * action or resource, and never lists the bucket", () => {
    expectLeastPrivilege(template);
  });

  it("invokes the scheduled functions once per schedule", () => {
    template.resourceCountIs("AWS::Lambda::EventInvokeConfig", 2);
    template.allResourcesProperties("AWS::Lambda::EventInvokeConfig", { MaximumRetryAttempts: 0 });
  });
});

describe("web stack", () => {
  const template = Template.fromStack(web);

  it("puts a JWT authorizer for the Cognito pool on the API route and the runner token authorizer on /api/runner/*; no route is open", () => {
    const routes = Object.values(template.findResources("AWS::ApiGatewayV2::Route")).map(
      (r) => (r as { Properties: Record<string, unknown> }).Properties,
    );
    expect(routes.map((r) => r.RouteKey).sort()).toEqual([
      "ANY /api/runner/{proxy+}",
      "ANY /api/{proxy+}",
    ]);
    for (const route of routes) {
      expect(route.AuthorizerId).toBeDefined();
      expect(route.AuthorizationType).toBe(
        route.RouteKey === "ANY /api/{proxy+}" ? "JWT" : "CUSTOM",
      );
    }
    template.hasResourceProperties("AWS::ApiGatewayV2::Authorizer", {
      AuthorizerType: "JWT",
      IdentitySource: ["$request.header.Authorization"],
      JwtConfiguration: {
        Audience: [{ Ref: Match.stringLikeRegexp("WebClient") }],
        Issuer: Match.objectLike({ "Fn::Join": Match.anyValue() }),
      },
    });
    template.hasResourceProperties("AWS::ApiGatewayV2::Authorizer", {
      AuthorizerType: "REQUEST",
      AuthorizerPayloadFormatVersion: "2.0",
      EnableSimpleResponses: true,
      IdentitySource: ["$request.header.Authorization"],
      AuthorizerResultTtlInSeconds: 300,
    });
    // The authorizer function reads the hash secret and nothing on the bucket or table.
    const authorizerPolicy = Object.entries(template.findResources("AWS::IAM::Policy")).find(
      ([id]) => id.startsWith("RunnerAuthorizer"),
    );
    if (authorizerPolicy === undefined) throw new Error("no authorizer policy");
    const actions = (
      authorizerPolicy[1] as { Properties: { PolicyDocument: { Statement: Statement[] } } }
    ).Properties.PolicyDocument.Statement.flatMap((st) => flatten(st.Action));
    expect(actions).toContain("secretsmanager:GetSecretValue");
    expect(actions.some((a) => typeof a === "string" && /^(s3|dynamodb):/.test(a))).toBe(false);
    template.hasResourceProperties("AWS::Lambda::Function", {
      Environment: {
        Variables: Match.objectLike({ RUNNER_TOKEN_SECRET_NAME: Match.anyValue() }),
      },
    });
    // Same-origin behind CloudFront: no CORS configuration at all.
    template.hasResourceProperties("AWS::ApiGatewayV2::Api", {
      ProtocolType: "HTTP",
      CorsConfiguration: Match.absent(),
    });
    template.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
      AccessLogSettings: Match.objectLike({ DestinationArn: Match.anyValue() }),
      DefaultRouteSettings: { ThrottlingBurstLimit: 50, ThrottlingRateLimit: 20 },
    });
  });

  it("rewrites app routes (deep links with dots included) to index.html, but not built files", () => {
    const [fn] = Object.values(template.findResources("AWS::CloudFront::Function"));
    const code = (fn as { Properties: { FunctionCode: string } }).Properties.FunctionCode;
    // CloudFront Functions are plain JavaScript: run the handler as the edge would.
    // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call -- our own inline code from the template, not input
    const handler = new Function(`${code}; return handler;`)() as (event: {
      request: { uri: string };
    }) => { uri: string };
    const rewrite = (uri: string) => handler({ request: { uri } }).uri;
    expect(rewrite("/")).toBe("/index.html");
    expect(rewrite("/jobs")).toBe("/index.html");
    expect(rewrite("/applications/ashby:foo.bar:1.2")).toBe("/index.html");
    expect(rewrite("/index.html")).toBe("/index.html");
    expect(rewrite("/config.json")).toBe("/config.json");
    expect(rewrite("/assets/index-abc.js")).toBe("/assets/index-abc.js");
  });

  it("sets the CSP and the other security headers on every response", () => {
    const csp = contentSecurityPolicy({
      loginHost: "example.auth.us-east-1.amazoncognito.com",
      cognitoIdp: "https://cognito-idp.us-east-1.amazonaws.com",
      artifactsHost: "bucket.s3.us-east-1.amazonaws.com",
    });
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    // PDF previews are presigned bucket URLs in an iframe; nothing else may be framed.
    expect(csp).toContain("frame-src https://bucket.s3.us-east-1.amazonaws.com;");
    // The runner's screenshots are presigned bucket URLs in <img>.
    expect(csp).toContain("img-src 'self' data: https://bucket.s3.us-east-1.amazonaws.com;");
    expect(csp).toContain("connect-src 'self' https://example.auth.us-east-1.amazoncognito.com");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");

    template.hasResourceProperties("AWS::CloudFront::ResponseHeadersPolicy", {
      ResponseHeadersPolicyConfig: Match.objectLike({
        SecurityHeadersConfig: Match.objectLike({
          ContentSecurityPolicy: {
            Override: true,
            ContentSecurityPolicy: Match.objectLike({
              "Fn::Join": [
                "",
                Match.arrayWith([Match.stringLikeRegexp("default-src 'none'; script-src 'self'")]),
              ],
            }),
          },
          StrictTransportSecurity: Match.objectLike({
            AccessControlMaxAgeSec: 31536000,
            IncludeSubdomains: true,
          }),
          ContentTypeOptions: { Override: true },
          FrameOptions: { FrameOption: "DENY", Override: true },
          ReferrerPolicy: Match.objectLike({ ReferrerPolicy: "strict-origin-when-cross-origin" }),
        }),
      }),
    });

    const distribution = Object.values(
      template.findResources("AWS::CloudFront::Distribution"),
    )[0] as {
      Properties: {
        DistributionConfig: {
          DefaultCacheBehavior: Record<string, unknown>;
          CacheBehaviors: Record<string, unknown>[];
          Origins: Record<string, unknown>[];
        };
      };
    };
    const config = distribution.Properties.DistributionConfig;
    expect(config.DefaultCacheBehavior).toMatchObject({
      ViewerProtocolPolicy: "redirect-to-https",
      ResponseHeadersPolicyId: expect.anything() as unknown,
    });
    const api = config.CacheBehaviors.find((b) => b.PathPattern === "/api/*");
    expect(api).toMatchObject({
      ViewerProtocolPolicy: "https-only",
      // CachePolicy CACHING_DISABLED and OriginRequestPolicy ALL_VIEWER_EXCEPT_HOST_HEADER (managed ids).
      CachePolicyId: "4135ea2d-6df8-44a3-9df3-4b5a84be39ad",
      OriginRequestPolicyId: "b689b0a8-53d0-40ab-baf2-68738e2966ac",
      ResponseHeadersPolicyId: expect.anything() as unknown,
    });
    expect(config.Origins.some((o) => "OriginAccessControlId" in o)).toBe(true);
  });

  it("keeps the web bucket private and deploys config.json next to the build", () => {
    template.hasResourceProperties("AWS::S3::Bucket", {
      PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true }),
    });
    template.hasResourceProperties("Custom::CDKBucketDeployment", {
      DistributionPaths: ["/*"],
      Prune: true,
    });
  });

  it("creates a public OAuth client using the code grant only, with the dev server as a second callback", () => {
    template.hasResourceProperties("AWS::Cognito::UserPoolClient", {
      GenerateSecret: false,
      AllowedOAuthFlows: ["code"],
      AllowedOAuthFlowsUserPoolClient: true,
      AllowedOAuthScopes: Match.arrayWith(["openid", "email", "profile"]),
      CallbackURLs: Match.arrayWith(["http://localhost:5173/"]),
      PreventUserExistenceErrors: "ENABLED",
      EnableTokenRevocation: true,
    });
    template.hasResourceProperties("AWS::Cognito::ManagedLoginBranding", {
      UseCognitoProvidedValues: true,
    });
  });

  it("lets the api function read config/, jobs/ and attempts/, write revisions, attempts, preferences and answers, send to the tailor queue, and nothing broader", () => {
    expectLeastPrivilege(template);
    const puts = statementsOf(template).filter((st) =>
      flatten(st.Action).some((a) => a === "s3:PutObject"),
    );
    const putResources = JSON.stringify(puts.map((st) => st.Resource));
    expect(putResources).toContain("config/preferences.yaml");
    expect(putResources).toContain("config/answers.yaml");
    expect(putResources).toContain("jobs/*");
    expect(putResources).toContain("attempts/*");
    const gets = statementsOf(template).filter((st) => flatten(st.Action).includes("s3:GetObject"));
    expect(JSON.stringify(gets.map((st) => st.Resource))).toContain("attempts/*");
    expect(putResources).not.toContain("config/*");
    expect(putResources).not.toContain("config/profile.yaml");
    const sends = statementsOf(template).filter((st) =>
      flatten(st.Action).includes("sqs:SendMessage"),
    );
    expect(sends).toHaveLength(1);
    for (const fn of Object.values(template.findResources("AWS::Lambda::Function"))) {
      const env = (fn as { Properties: { Environment?: { Variables: Record<string, string> } } })
        .Properties.Environment?.Variables;
      expect(Object.keys(env ?? {})).not.toContain("ANTHROPIC_KEY_SECRET");
    }
    template.hasResourceProperties("AWS::Lambda::Function", {
      // Back to 3 once the account Lambda quota is raised (web-stack.ts, owner-todo §3).
      ReservedConcurrentExecutions: Match.absent(),
      Environment: {
        Variables: Match.objectLike({ POWERTOOLS_SERVICE_NAME: "runner-authorizer" }),
      },
    });
    template.hasResourceProperties("AWS::Lambda::Function", {
      Environment: { Variables: Match.objectLike({ TAILOR_QUEUE_URL: Match.anyValue() }) },
    });
    template.hasResourceProperties("AWS::Lambda::Function", {
      Layers: [{ Ref: Match.stringLikeRegexp("TypstLayer") }],
      Environment: { Variables: Match.objectLike({ JA_TEMPLATES_DIR: "/var/task/templates" }) },
    });
  });

  it("exports what the owner and the CLI need", () => {
    template.hasOutput("WebUrl", {});
    template.hasOutput("ApiEndpoint", {});
    template.hasOutput("UserPoolClientId", {});
    template.hasOutput("LoginHost", {});
  });
});

describe("observability stack", () => {
  const template = Template.fromStack(observability);

  it("emails the alert address and sets the AWS budget at $25 and $50", () => {
    template.hasResourceProperties("AWS::SNS::Subscription", {
      Protocol: "email",
      Endpoint: "alerts@example.com",
    });
    template.hasResourceProperties("AWS::Budgets::Budget", {
      Budget: Match.objectLike({ BudgetLimit: { Amount: 50, Unit: "USD" } }),
      NotificationsWithSubscribers: [
        Match.objectLike({ Notification: Match.objectLike({ Threshold: 25 }) }),
        Match.objectLike({ Notification: Match.objectLike({ Threshold: 50 }) }),
      ],
    });
  });

  it("alarms on the DLQs, function errors, stale discovery, the LLM budget, expired leases and a stale runner", () => {
    const names = Object.values(template.findResources("AWS::CloudWatch::Alarm"))
      .map((r) => (r as { Properties: { AlarmName: string } }).Properties.AlarmName)
      .sort();
    expect(names).toEqual([
      "job-agent-ApiErrorRate",
      "job-agent-ApiServerErrors",
      "job-agent-DigestErrorRate",
      "job-agent-DiscoverErrorRate",
      "job-agent-DiscoveryStale",
      "job-agent-EvaluateDlqNotEmpty",
      "job-agent-EvaluateErrorRate",
      "job-agent-LeaseExpired",
      "job-agent-LlmBudget80Percent",
      "job-agent-LlmBudgetExhausted",
      "job-agent-RunnerAuthorizerErrorRate",
      "job-agent-RunnerStale",
      "job-agent-SweeperErrorRate",
      "job-agent-TailorDlqNotEmpty",
      "job-agent-TailorErrorRate",
    ]);
    template.hasResourceProperties("AWS::CloudWatch::Alarm", {
      AlarmName: "job-agent-RunnerStale",
      Threshold: 1,
      TreatMissingData: "notBreaching",
      Dimensions: Match.arrayWith([{ Name: "stage", Value: "sweeper" }]),
    });
    template.hasResourceProperties("AWS::CloudWatch::Alarm", {
      AlarmName: "job-agent-DiscoveryStale",
      TreatMissingData: "breaching",
      EvaluationPeriods: 14,
    });
    // The budget alarms combine the evaluate and tailor dimension sets (one shared daily counter).
    const budgetAlarms = template.findResources("AWS::CloudWatch::Alarm", {
      Properties: { TreatMissingData: "ignore", Threshold: Match.anyValue() },
    });
    const stagesOf = (name: string) => {
      const alarm = Object.values(budgetAlarms).find(
        (a) => (a.Properties as { AlarmName: string }).AlarmName === name,
      );
      const metrics = (alarm?.Properties as { Metrics: unknown[] }).Metrics as {
        MetricStat?: {
          Metric: { MetricName: string; Dimensions: { Name: string; Value: string }[] };
        };
      }[];
      return metrics
        .flatMap((m) => (m.MetricStat === undefined ? [] : [m.MetricStat.Metric]))
        .map((m) => `${m.MetricName}:${m.Dimensions.find((d) => d.Name === "stage")?.Value ?? "?"}`)
        .sort();
    };
    expect(stagesOf("job-agent-LlmBudget80Percent")).toEqual([
      "LlmBudgetUsedPercent:evaluate",
      "LlmBudgetUsedPercent:tailor",
    ]);
    expect(stagesOf("job-agent-LlmBudgetExhausted")).toEqual([
      "LlmBudgetExhausted:evaluate",
      "LlmBudgetExhausted:tailor",
    ]);
    template.hasResourceProperties("AWS::CloudWatch::Alarm", {
      AlarmName: "job-agent-LlmBudget80Percent",
      Threshold: 80,
      TreatMissingData: "ignore",
    });
  });

  it("creates no budget without an email, but keeps the alarms", () => {
    const silent = Template.fromStack(app().observability);
    silent.resourceCountIs("AWS::Budgets::Budget", 0);
    silent.resourceCountIs("AWS::SNS::Subscription", 0);
    silent.resourceCountIs("AWS::CloudWatch::Alarm", 15);
  });

  it("draws the dashboard", () => {
    template.hasResourceProperties("AWS::CloudWatch::Dashboard", { DashboardName: "job-agent" });
  });

  it("sends the daily digest at 13:00 UTC through the alert topic, with read-only table access", () => {
    template.hasResourceProperties("AWS::Scheduler::Schedule", {
      ScheduleExpression: "cron(0 13 * * ? *)",
      State: "ENABLED",
    });
    template.hasResourceProperties("AWS::Lambda::Function", {
      Environment: {
        Variables: Match.objectLike({
          ALERT_TOPIC_ARN: Match.anyValue(),
          WEB_URL: Match.anyValue(),
        }),
      },
    });
    expectLeastPrivilege(template);
    const statements = statementsOf(template);
    expect(statements.some((st) => flatten(st.Action).includes("sns:Publish"))).toBe(true);
    for (const st of statements) {
      const actions = flatten(st.Action);
      expect(
        actions.some(
          (a) => typeof a === "string" && /^dynamodb:(Put|Update|Delete|BatchWrite)/.test(a),
        ),
      ).toBe(false);
      expect(actions.some((a) => typeof a === "string" && a.startsWith("s3:"))).toBe(false);
    }
  });
});
