import { JobId } from "@job-agent/core";
import { createQuestionsFetcher } from "@job-agent/pipeline";
import { createConfigLoader, createStore } from "@job-agent/store";
import { defineCommand } from "citty";
import { cloudFormationOutput, resolveBucket, resolveTable, withAwsHelp } from "../aws.ts";
import { resolveRepoRoot } from "../fs.ts";
import { withErrors } from "../run.ts";
import { runTailoring } from "../tailor-run.ts";

export const tailor = defineCommand({
  meta: {
    name: "tailor",
    description:
      "Run the tailor stage for one application in the cloud store from this machine (same steps, config and store as the Lambda; spends money)",
  },
  args: {
    jobId: {
      type: "positional",
      description: "The job id of an application in `tailoring`, e.g. greenhouse:acme:4012345",
      required: true,
    },
    yes: { type: "boolean", description: "Don't ask before spending more than $1" },
    typst: { type: "string", description: "Path to the typst binary (default: found)" },
    table: {
      type: "string",
      description: "Table name (default: $JA_TABLE or the JobAgentData stack output)",
    },
    bucket: {
      type: "string",
      description: "Artifacts bucket (default: $JA_BUCKET or the stack output)",
    },
    root: { type: "string", description: "Repository root (default: found from cwd or $JA_ROOT)" },
  },
  run({ args }) {
    return withErrors(async () => {
      const root = resolveRepoRoot(args.root);
      const jobId = JobId.parse(args.jobId);
      const log = (line: string) => {
        console.error(line);
      };
      const outcome = await withAwsHelp(async () => {
        const lookup = cloudFormationOutput();
        const [tableName, bucket] = await Promise.all([
          resolveTable(args.table, process.env, lookup),
          resolveBucket(args.bucket, process.env, lookup),
        ]);
        const store = createStore({ tableName, bucket, region: process.env.AWS_REGION });
        // The pushed config, as the Lambda sees it: `ja config push` first if you edited locally.
        const config = createConfigLoader(store.objects);
        const [profile, preferences, answers] = await Promise.all([
          config.load("profile"),
          config.load("preferences"),
          config.load("answers"),
        ]);
        return runTailoring({
          root,
          command: "tailor",
          store,
          jobIds: [jobId],
          profile: profile.value,
          preferences: preferences.value,
          bank: answers.value,
          fetchQuestions: createQuestionsFetcher(config, { fetch }),
          yes: args.yes === true,
          typst: args.typst,
          now: () => new Date(),
          log,
        });
      });
      const result = outcome.results[0];
      if (result?.outcome !== "ready_for_review") process.exitCode = 1;
      console.log(
        `${outcome.calls} call(s), $${outcome.usage.costUsd.toFixed(2)}; open the review queue to see it`,
      );
    });
  },
});
