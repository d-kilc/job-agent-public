import type { App, StackProps } from "aws-cdk-lib";
import { AuthStack } from "./auth-stack.ts";
import { DataStack } from "./data-stack.ts";
import { InboxStack } from "./inbox-stack.ts";
import { ObservabilityStack } from "./observability-stack.ts";
import { PipelineStack } from "./pipeline-stack.ts";
import { WebStack } from "./web-stack.ts";

export interface StackOptions {
  /** Where alarms and the AWS Budget email (`ALERT_EMAIL`). */
  alertEmail?: string;
  /** The built web app to deploy (`apps/web/dist`); the tests point this at a fixture. */
  webDistPath: string;
  /** The Typst layer directory (`ensureTypstLayer()`); the tests point this at a fixture. */
  typstLayerPath: string;
  /**
   * Inbound email (`INBOX_DOMAIN`, `INBOX_FORWARDER`, D-032). Without both, no inbox stack is
   * created and bin/app.ts warns.
   */
  inbox?: { domain: string; forwarder: string };
}

/** Builds every stack. Shared by bin/app.ts and the tests so they check exactly what deploys. */
export function createStacks(app: App, props: StackProps = {}, options: StackOptions) {
  const data = new DataStack(app, "JobAgentData", props);
  const auth = new AuthStack(app, "JobAgentAuth", props);
  const pipeline = new PipelineStack(app, "JobAgentPipeline", {
    ...props,
    table: data.table,
    artifactsBucket: data.artifactsBucket,
    anthropicKeySecret: data.anthropicKeySecret,
    typstLayerPath: options.typstLayerPath,
  });
  const web = new WebStack(app, "JobAgentWeb", {
    ...props,
    table: data.table,
    artifactsBucket: data.artifactsBucket,
    userPool: auth.userPool,
    userPoolDomain: auth.domain,
    webDistPath: options.webDistPath,
    tailorQueue: pipeline.tailorQueue,
    typstLayerPath: options.typstLayerPath,
    runnerTokenHashSecret: data.runnerTokenHashSecret,
  });
  const observability = new ObservabilityStack(app, "JobAgentObservability", {
    ...props,
    alertEmail: options.alertEmail,
    table: data.table,
    artifactsBucket: data.artifactsBucket,
    webUrl: `https://${web.distribution.distributionDomainName}`,
    deadLetterQueues: [
      { name: "Evaluate", queue: pipeline.evaluateDlq },
      { name: "Tailor", queue: pipeline.tailorDlq },
    ],
    queues: [
      { name: "Evaluate", queue: pipeline.evaluateQueue },
      { name: "Tailor", queue: pipeline.tailorQueue },
    ],
    functions: [
      { name: "Discover", function: pipeline.discoverFunction },
      { name: "Evaluate", function: pipeline.evaluateFunction },
      { name: "Tailor", function: pipeline.tailorFunction },
      { name: "Sweeper", function: pipeline.sweeperFunction },
      { name: "Api", function: web.apiFunction },
      { name: "RunnerAuthorizer", function: web.runnerAuthorizerFunction },
    ],
    httpApi: web.httpApi,
  });
  const webUrl = `https://${web.distribution.distributionDomainName}`;
  const inbox =
    options.inbox === undefined
      ? null
      : new InboxStack(app, "JobAgentInbox", {
          ...props,
          table: data.table,
          artifactsBucket: data.artifactsBucket,
          anthropicKeySecret: data.anthropicKeySecret,
          alertTopic: observability.alertTopic,
          webUrl,
          inboxDomain: options.inbox.domain,
          forwarder: options.inbox.forwarder,
        });
  return { data, auth, pipeline, web, observability, inbox };
}
