import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseConfigFile, type Profile } from "@job-agent/core";
import {
  SAMPLE_COVER_LETTER,
  SAMPLE_TAILORED_RESUME,
  TypstNotFoundError,
  buildCoverLetterData,
  buildResumeData,
  findTypst,
  renderDocument,
} from "@job-agent/documents";
import { defineCommand } from "citty";
import { repoFileReader, resolveRepoRoot } from "../fs.ts";
import { withErrors } from "../run.ts";

export const RENDER_OUT_DIR = join(".local", "out");

/** The committed fictional profile: template work never touches your real one. */
async function exampleProfile(root: string): Promise<Profile> {
  const text = await repoFileReader(root)("profile/profile.example.yaml");
  if (text === null) throw new Error("profile/profile.example.yaml is missing");
  const parsed = parseConfigFile("profile", text);
  if (!parsed.ok) throw new Error(parsed.issues.join("\n"));
  return parsed.value;
}

export const render = defineCommand({
  meta: {
    name: "render",
    description:
      "Render the sample resume and cover letter for the example profile with Typst into .local/out, to iterate on the templates",
  },
  args: {
    out: { type: "string", description: `Output directory (default ${RENDER_OUT_DIR})` },
    typst: { type: "string", description: "Path to the typst binary (default: found)" },
    root: { type: "string", description: "Repository root (default: found from cwd or $JA_ROOT)" },
  },
  run({ args }) {
    return withErrors(async () => {
      const root = resolveRepoRoot(args.root);
      const typst = findTypst({ explicit: args.typst ?? null, cwd: root });
      if (typst === null) throw new TypstNotFoundError();
      const profile = await exampleProfile(root);
      const out = args.out ?? join(root, RENDER_OUT_DIR);
      await mkdir(out, { recursive: true });

      const resume = await renderDocument(
        "resume",
        buildResumeData(profile, SAMPLE_TAILORED_RESUME),
        {
          typst,
        },
      );
      const resumePath = join(out, "resume.pdf");
      await writeFile(resumePath, resume.pdf);
      console.log(`${resumePath} (${resume.pages} page${resume.pages === 1 ? "" : "s"})`);

      const letter = await renderDocument(
        "cover_letter",
        buildCoverLetterData(
          profile,
          SAMPLE_COVER_LETTER,
          { companyName: "Acme", title: "Senior Software Engineer" },
          new Date(),
        ),
        { typst },
      );
      const letterPath = join(out, "cover-letter.pdf");
      await writeFile(letterPath, letter.pdf);
      console.log(`${letterPath} (${letter.pages} page${letter.pages === 1 ? "" : "s"})`);
    });
  },
});
