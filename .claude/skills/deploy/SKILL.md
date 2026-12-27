---
name: deploy
description: Deploy the CDK app to AWS after verifying the target account, showing the diff, and getting the owner's explicit confirmation. Invoked by the owner only.
disable-model-invocation: true
---

# Deploy to AWS

Deploying changes the owner's live system and can cost money or affect their data. Every step below is required.

1. **Target:** run `aws sts get-caller-identity` and show the account id, the role or user, and `AWS_REGION` (expected: `us-east-1`). If credentials are missing or expired, stop and ask the owner to sign in (`aws sso login --profile <profile>`).
2. **User guide:** check that `docs/user-guide.md` matches what is about to go live (pages, buttons, limits, schedules, what is set up). Fix and commit it first if not.
3. **Quality gate:** `pnpm check`, `pnpm build` (the web stack deploys `apps/web/dist`) and `pnpm --filter @job-agent/infra synth` must pass. Synth includes cdk-nag. Check that `ALERT_EMAIL` is set, exported or in `.env` (the CDK app loads `.env`; synth warns when it is missing): without it the observability stack deploys with no subscriber and no AWS Budget (synth warns). If `JobAgentInbox` is already deployed (`aws cloudformation describe-stacks --stack-name JobAgentInbox`), check that `INBOX_DOMAIN` and `INBOX_FORWARDER` are set too (exported or in `.env`): without them the app leaves the inbox stack out and its changes stop deploying (docs/infrastructure.md#runbooks, D-032).
4. **Review:** if anything under `apps/infra` changed since the last deploy, run the `infra-reviewer` agent and include its recommendation.
5. **Diff:** `pnpm --filter @job-agent/infra diff`. Summarise it per stack. Call out IAM or security changes, and especially any **replacement or deletion** of stateful resources (DynamoDB, S3 data buckets, Cognito, secrets). If one appears, stop and get a separate, explicit confirmation that names the resource.
6. **Confirm:** ask the owner to approve deploying the named stacks. Proceed only on a clear yes.
7. **Deploy:** `pnpm --filter @job-agent/infra cdk deploy <stacks or --all> --require-approval never`. The approval just happened in step 6.
8. **Afterwards:** show the stack outputs (`WebUrl`, `ApiEndpoint`, `UserPoolClientId`, `LoginHost`, the user pool id), run any smoke checks relevant to the change (for example an unauthenticated `curl` of `<WebUrl>/api/settings` must return 401, and the CSP header must be present), and list the manual steps still needed (secrets to set, `pnpm ja config push`, a Cognito user to create with `admin-create-user`, the `.env` values for `pnpm dev`).
