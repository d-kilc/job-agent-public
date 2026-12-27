# @job-agent/infra

AWS CDK app. `lib/stacks.ts` wires every stack and is shared with the tests. cdk-nag (AwsSolutions) runs on every synth and in the tests; acknowledge a rule only per construct with a written reason.

```sh
pnpm --filter @job-agent/infra synth
pnpm --filter @job-agent/infra diff
```

Deploy only through the `/deploy` skill (diff → review → confirm). See [docs/infrastructure.md](../../docs/infrastructure.md).
