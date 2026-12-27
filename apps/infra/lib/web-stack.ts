import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  CfnOutput,
  Duration,
  Fn,
  RemovalPolicy,
  Stack,
  type StackProps,
  Validations,
} from "aws-cdk-lib";
import { HttpApi, HttpMethod, type CfnStage } from "aws-cdk-lib/aws-apigatewayv2";
import {
  HttpJwtAuthorizer,
  HttpLambdaAuthorizer,
  HttpLambdaResponseType,
} from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  Function as CloudFrontFunction,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  HeadersFrameOption,
  HeadersReferrerPolicy,
  HttpVersion,
  OriginProtocolPolicy,
  OriginRequestPolicy,
  OriginSslPolicy,
  ResponseHeadersPolicy,
  ViewerProtocolPolicy,
} from "aws-cdk-lib/aws-cloudfront";
import { HttpOrigin, S3BucketOrigin } from "aws-cdk-lib/aws-cloudfront-origins";
import {
  CfnManagedLoginBranding,
  OAuthScope,
  type IUserPool,
  type IUserPoolDomain,
  UserPoolClient,
} from "aws-cdk-lib/aws-cognito";
import type { ITableV2 } from "aws-cdk-lib/aws-dynamodb";
import type { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { BlockPublicAccess, Bucket, BucketEncryption, type IBucket } from "aws-cdk-lib/aws-s3";
import { BucketDeployment, CacheControl, Source } from "aws-cdk-lib/aws-s3-deployment";
import type { ISecret } from "aws-cdk-lib/aws-secretsmanager";
import type { IQueue } from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import { REPO_ROOT, SHARED_LAMBDA_ENV, grantGetObjects, nodeFunction } from "./lambda.ts";
import { typstLayer } from "./typst-layer.ts";

export interface WebStackProps extends StackProps {
  table: ITableV2;
  artifactsBucket: IBucket;
  userPool: IUserPool;
  /** The managed login domain from the auth stack. */
  userPoolDomain: IUserPoolDomain;
  /** The built web app (`apps/web/dist`). Tests point this at a fixture. */
  webDistPath: string;
  /** Promote and regenerate send the job here. */
  tailorQueue: IQueue;
  /** The built Typst layer directory (edited cover letters are re-rendered by the API). */
  typstLayerPath: string;
  /** The hash the runner authorizer compares bearer tokens against (docs/runner.md#authentication). */
  runnerTokenHashSecret: ISecret;
}

/** Where CloudFront mounts the API; `services/api` serves the same prefix. */
export const API_BASE_PATH = "/api";
/** The Vite dev server, allowed as an OAuth callback so the deployed login works locally. */
export const DEV_ORIGIN = "http://localhost:5173";
export const API_TIMEOUT = Duration.seconds(15);
/** The runner's routes, behind the token authorizer instead of the JWT one. */
export const RUNNER_PATH = `${API_BASE_PATH}/runner/{proxy+}`;
/** How long the gateway caches an authorizer verdict per token; a rotated token is refused after this. */
export const RUNNER_AUTH_CACHE = Duration.minutes(5);

/**
 * Serves the SPA at a CloudFront URL with `/api/*` on the same origin, and the only route into the
 * API is a JWT-authorised HTTP API. One stack (D-024): the OAuth callback URL, the JWT audience and
 * the API origin reference each other, which no two-stack split can express without a cycle.
 */
export class WebStack extends Stack {
  readonly apiFunction: NodejsFunction;
  readonly runnerAuthorizerFunction: NodejsFunction;
  readonly httpApi: HttpApi;
  readonly distribution: Distribution;
  readonly webClient: UserPoolClient;

  constructor(scope: Construct, id: string, props: WebStackProps) {
    super(scope, id, props);
    if (!existsSync(join(props.webDistPath, "index.html"))) {
      throw new Error(
        `${props.webDistPath} has no index.html: run \`pnpm build\` before synthesizing the web stack`,
      );
    }

    // ---- API ----
    this.apiFunction = nodeFunction(this, "Api", {
      entry: join(REPO_ROOT, "services/api/src/handler.ts"),
      memorySize: 512,
      timeout: API_TIMEOUT,
      environment: {
        ...SHARED_LAMBDA_ENV,
        TABLE_NAME: props.table.tableName,
        BUCKET_NAME: props.artifactsBucket.bucketName,
        TAILOR_QUEUE_URL: props.tailorQueue.queueUrl,
        POWERTOOLS_SERVICE_NAME: "api",
      },
      layers: [typstLayer(this, props.typstLayerPath)],
      templates: true,
      iam5Reason:
        "The table's indexes (table/index/*) and s3:GetObject on keys under config/, jobs/ and attempts/ (the prefixes presigned GET URLs are limited to); s3:PutObject* (with s3:Abort* for multipart cleanup) on jobs/ (user revisions), attempts/ (the runner's presigned uploads) and on config/preferences.yaml and config/answers.yaml; no bucket listing.",
    });
    props.table.grantReadWriteData(this.apiFunction);
    grantGetObjects(this.apiFunction, props.artifactsBucket, ["config/*", "jobs/*", "attempts/*"]);
    props.artifactsBucket.grantPut(this.apiFunction, "config/preferences.yaml");
    props.artifactsBucket.grantPut(this.apiFunction, "config/answers.yaml");
    props.artifactsBucket.grantPut(this.apiFunction, "jobs/*");
    props.artifactsBucket.grantPut(this.apiFunction, "attempts/*");
    props.tailorQueue.grantSendMessages(this.apiFunction);

    // The runner's bearer token is checked here against the stored hash, in constant time; the
    // API function then sees `requestContext.authorizer.lambda.runnerId` and nothing else.
    this.runnerAuthorizerFunction = nodeFunction(this, "RunnerAuthorizer", {
      entry: join(REPO_ROOT, "services/api/src/runner-authorizer.ts"),
      memorySize: 256,
      timeout: Duration.seconds(5),
      // Temporarily no reserved concurrency: the account's Lambda limit is the new-account 10, and
      // AWS refuses any reservation that leaves fewer than 10 unreserved. Junk-token cost is still
      // bounded by the API throttle (20 rps, burst 50) and the 300 s authorizer cache. Restore
      // `reservedConcurrentExecutions: 3` once the quota increase to 1000 lands (owner-todo §3).
      environment: {
        ...SHARED_LAMBDA_ENV,
        RUNNER_TOKEN_SECRET_NAME: props.runnerTokenHashSecret.secretArn,
        POWERTOOLS_SERVICE_NAME: "runner-authorizer",
      },
      iam5Reason: "Reads one secret (the runner token hash) and writes its own logs; nothing else.",
    });
    props.runnerTokenHashSecret.grantRead(this.runnerAuthorizerFunction);

    this.httpApi = new HttpApi(this, "HttpApi", {
      description: "job-agent: the web app's API (reached through CloudFront /api/*)",
      createDefaultStage: true,
      // Same-origin behind CloudFront: no CORS. The dev server proxies /api instead.
    });
    const accessLogs = new LogGroup(this, "HttpApiAccessLogs", {
      retention: RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const stage = this.httpApi.defaultStage?.node.defaultChild as CfnStage | undefined;
    if (stage === undefined) throw new Error("the HTTP API has no default stage");
    stage.accessLogSettings = {
      destinationArn: accessLogs.logGroupArn,
      format: JSON.stringify({
        requestId: "$context.requestId",
        requestTime: "$context.requestTime",
        httpMethod: "$context.httpMethod",
        path: "$context.path",
        status: "$context.status",
        responseLength: "$context.responseLength",
        integrationError: "$context.integrationErrorMessage",
        authorizerError: "$context.authorizer.error",
      }),
    };
    // One user: a burst beyond this is a bug or abuse, and the cap bounds the Lambda bill.
    stage.defaultRouteSettings = { throttlingBurstLimit: 50, throttlingRateLimit: 20 };

    // ---- Web hosting ----
    const webBucket = new Bucket(this, "WebBucket", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    Validations.of(webBucket).acknowledge({
      id: "AwsSolutions-S1",
      reason: "Holds only the public, built web app; CloudFront is the only reader (OAC).",
    });

    const loginHost = `${props.userPoolDomain.domainName}.auth.${this.region}.amazoncognito.com`;
    const headers = new ResponseHeadersPolicy(this, "SecurityHeaders", {
      comment: "job-agent web app",
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          override: true,
          contentSecurityPolicy: contentSecurityPolicy({
            loginHost,
            cognitoIdp: `https://cognito-idp.${this.region}.amazonaws.com`,
            artifactsHost: props.artifactsBucket.bucketRegionalDomainName,
          }),
        },
        strictTransportSecurity: {
          override: true,
          accessControlMaxAge: Duration.days(365),
          includeSubdomains: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { override: true, frameOption: HeadersFrameOption.DENY },
        referrerPolicy: {
          override: true,
          referrerPolicy: HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
        },
      },
      customHeadersBehavior: {
        customHeaders: [
          {
            header: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=()",
            override: true,
          },
        ],
      },
    });

    // Deep links (/applications/greenhouse:acme:1) serve the SPA shell; real files pass through.
    // A CloudFront Function rather than custom error pages, so API errors stay API errors.
    const spaRouter = new CloudFrontFunction(this, "SpaRouter", {
      runtime: FunctionRuntime.JS_2_0,
      comment: "job-agent: serve index.html for every path that is not a built file",
      // The bucket holds only root files (index.html, config.json, favicons) and /assets/*.
      // Everything else is an app route, including deep links whose job id contains a dot.
      code: FunctionCode.fromInline(
        [
          "function handler(event) {",
          "  var request = event.request;",
          "  var uri = request.uri;",
          "  var rootFile = uri.lastIndexOf('/') === 0 && uri.indexOf('.') !== -1;",
          "  if (!rootFile && uri.indexOf('/assets/') !== 0) { request.uri = '/index.html'; }",
          "  return request;",
          "}",
        ].join("\n"),
      ),
    });

    // "https://<id>.execute-api.<region>.amazonaws.com" -> the host.
    const apiHost = Fn.select(2, Fn.split("/", this.httpApi.apiEndpoint));
    this.distribution = new Distribution(this, "Distribution", {
      comment: "job-agent web app and API",
      defaultRootObject: "index.html",
      httpVersion: HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: S3BucketOrigin.withOriginAccessControl(webBucket),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        functionAssociations: [
          { function: spaRouter, eventType: FunctionEventType.VIEWER_REQUEST },
        ],
      },
      additionalBehaviors: {
        [`${API_BASE_PATH}/*`]: {
          origin: new HttpOrigin(apiHost, {
            protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
            originSslProtocols: [OriginSslPolicy.TLS_V1_2],
          }),
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: AllowedMethods.ALLOW_ALL,
          cachePolicy: CachePolicy.CACHING_DISABLED,
          // Forwards the Authorization header and query string; the Host header must stay the API's.
          originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: headers,
        },
      },
    });
    Validations.of(this.distribution).acknowledge({
      id: "AwsSolutions-CFR1",
      reason: "One user who travels; geo restriction would lock them out for no gain.",
    });
    Validations.of(this.distribution).acknowledge({
      id: "AwsSolutions-CFR2",
      reason:
        "Every API route needs a Cognito JWT (TOTP MFA), except /api/runner/* which needs the runner's bearer token (hash-compared by a Lambda authorizer), and the SPA is public static files; a WAF would cost more than the rest of the system.",
    });
    Validations.of(this.distribution).acknowledge({
      id: "AwsSolutions-CFR3",
      reason:
        "Access logs for a single user's app would need a log bucket for little value; API Gateway access logs cover the API.",
    });
    Validations.of(this.distribution).acknowledge({
      id: "AwsSolutions-CFR4",
      reason:
        "The default CloudFront certificate is in use (no custom domain, Q4), and its minimum TLS version cannot be raised; modern browsers negotiate TLS 1.2+ anyway.",
    });

    const webUrl = `https://${this.distribution.distributionDomainName}`;

    // ---- Login (OAuth client lives here because it must name the web URL) ----
    // A standalone construct (not userPool.addClient) so the client lives in this stack:
    // it names the CloudFront domain, and the auth stack must not depend on this one.
    this.webClient = new UserPoolClient(this, "WebClient", {
      userPool: props.userPool,
      generateSecret: false,
      preventUserExistenceErrors: true,
      authFlows: { userSrp: false, userPassword: false, custom: false, adminUserPassword: false },
      oAuth: {
        flows: { authorizationCodeGrant: true, implicitCodeGrant: false },
        scopes: [OAuthScope.OPENID, OAuthScope.EMAIL, OAuthScope.PROFILE],
        callbackUrls: [`${webUrl}/`, `${DEV_ORIGIN}/`],
        logoutUrls: [`${webUrl}/`, `${DEV_ORIGIN}/`],
      },
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
      enableTokenRevocation: true,
    });
    // Managed login needs a branding style per client; Cognito's defaults are fine.
    new CfnManagedLoginBranding(this, "LoginBranding", {
      userPoolId: props.userPool.userPoolId,
      clientId: this.webClient.userPoolClientId,
      useCognitoProvidedValues: true,
    });

    const authorizer = new HttpJwtAuthorizer(
      "JwtAuthorizer",
      `https://cognito-idp.${this.region}.amazonaws.com/${props.userPool.userPoolId}`,
      {
        jwtAudience: [this.webClient.userPoolClientId],
      },
    );
    const integration = new HttpLambdaIntegration("ApiIntegration", this.apiFunction);
    this.httpApi.addRoutes({
      path: `${API_BASE_PATH}/{proxy+}`,
      methods: [HttpMethod.ANY],
      integration,
      authorizer,
    });
    // The more specific route wins: /api/runner/* never reaches the JWT authorizer.
    this.httpApi.addRoutes({
      path: RUNNER_PATH,
      methods: [HttpMethod.ANY],
      integration,
      authorizer: new HttpLambdaAuthorizer("RunnerTokenAuthorizer", this.runnerAuthorizerFunction, {
        responseTypes: [HttpLambdaResponseType.SIMPLE],
        identitySource: ["$request.header.Authorization"],
        resultsCacheTtl: RUNNER_AUTH_CACHE,
      }),
    });

    // ---- Deploy the SPA and its runtime configuration ----
    new BucketDeployment(this, "WebDeployment", {
      destinationBucket: webBucket,
      sources: [
        Source.asset(props.webDistPath),
        Source.jsonData("config.json", {
          apiBaseUrl: API_BASE_PATH,
          auth: {
            region: this.region,
            userPoolId: props.userPool.userPoolId,
            clientId: this.webClient.userPoolClientId,
            domain: loginHost,
          },
        }),
      ],
      distribution: this.distribution,
      distributionPaths: ["/*"],
      // One user: revalidating every file is cheaper than ever serving a stale index.html.
      cacheControl: [CacheControl.noCache()],
      prune: true,
      memoryLimit: 512,
    });
    // BucketDeployment uses a CDK-provided singleton Lambda (a stack-level child) that copies the
    // asset into the bucket. Its role is CDK's; it only touches the asset bucket and the web bucket.
    const deployer = this.node.children.find((c) =>
      c.node.id.startsWith("Custom::CDKBucketDeployment"),
    );
    if (deployer === undefined) throw new Error("BucketDeployment singleton function not found");
    Validations.of(deployer).acknowledge({
      id: "AwsSolutions-IAM4",
      reason:
        "CDK's BucketDeployment handler uses AWSLambdaBasicExecutionRole for CloudWatch Logs only.",
    });
    Validations.of(deployer).acknowledge({
      id: "AwsSolutions-IAM5",
      reason:
        "CDK's BucketDeployment handler needs read on the CDK asset bucket, read/write/delete on the web bucket (prune) and a CloudFront invalidation, which is a wildcard-only action.",
    });
    Validations.of(deployer).acknowledge({
      id: "AwsSolutions-L1",
      reason:
        "The handler's Python runtime is chosen by aws-cdk-lib; it is updated with the CDK dependency.",
    });

    new CfnOutput(this, "WebUrl", { value: webUrl });
    new CfnOutput(this, "ApiEndpoint", { value: this.httpApi.apiEndpoint });
    new CfnOutput(this, "UserPoolClientId", { value: this.webClient.userPoolClientId });
    new CfnOutput(this, "LoginHost", { value: loginHost });
  }
}

/**
 * The SPA's policy: scripts, styles and fonts only from the site itself; images from the site and
 * the artifacts bucket (the runner's screenshots, by presigned URL); XHR only to the same origin
 * (the API is proxied there), Cognito's token endpoint and its OIDC discovery; frames only for the
 * PDF previews (presigned URLs on the artifacts bucket); no plugins, no base tag, no form posts
 * elsewhere (docs/frontend-and-api.md#hosting).
 */
export function contentSecurityPolicy(hosts: {
  loginHost: string;
  cognitoIdp: string;
  /** The artifacts bucket's regional domain, where presigned PDF and screenshot URLs point. */
  artifactsHost: string;
}): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    `img-src 'self' data: https://${hosts.artifactsHost}`,
    "font-src 'self'",
    `connect-src 'self' https://${hosts.loginHost} ${hosts.cognitoIdp}`,
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    `frame-src https://${hosts.artifactsHost}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "upgrade-insecure-requests",
  ].join("; ");
}
