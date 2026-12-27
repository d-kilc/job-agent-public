# Documents

How your truthful source material becomes a tailored resume, cover letter and form answers.

## The master profile

`profile/profile.yaml`, schema `Profile` in `packages/core/src/profile.ts`, documented for you in [profile/README.md](../profile/README.md).

- **Bullets are the atoms.** Each achievement is written once, with a permanent id and tags. Write bullets with real numbers and clear scope ("Led…", "Designed…", "Contributed to…"). The tailoring step may rephrase and reorder them but can't strengthen them.
- **Summaries** are alternative professional summaries; tailoring picks or lightly adapts one.
- **Facts** are other true statements (relocation, clearances, languages, a notable talk) usable in cover letters and answers but not printed as resume bullets.
- **Projects** may appear on a resume when they fit the posting. `inDocuments: false` keeps one out of resumes and cover letters (those steps never see it, and the checks reject it); answers may still cite it (D-035).
- Write more bullets than any single resume needs. Selection is the point: 5–8 bullets per recent role is a good bank.
- The `import-profile` skill drafts `profile.yaml` from an existing resume and asks you about anything it can't verify. It never invents metrics.

## The fidelity contract

Every generated line carries the ids of the profile entries it came from. That one rule enables the deterministic checks and the LLM judge described in [llm.md](llm.md#verify-fidelity), and lets the review screen show the source beside every line. A tailored document that fails fidelity never reaches review.

## Resume layout

Designed for ATS parsing first and human skimming second.

- Single column. No tables, text boxes, columns, icons, images, headers or footers carrying content.
- Real, selectable text in a standard font, 10.5–11 pt body. Embed fonts.
- Standard section headings in this order: Summary, Experience, Projects (optional), Education, Skills.
- Each role: title, company, location, and dates (`Mar 2022 – Present`), then bullets.
- One page, or two if the profile has over 10 years of experience.
- PDF title metadata `First-Last-Resume.pdf`. Downloads from the web app are named `First_Last_Job_Title.pdf`, with `_Cover_Letter` added for the letter (`downloadFileName`).
- Contact line: email, phone, location, and links from `basics.links`.

## Rendering with Typst

Decision D-009 ([decisions.md](decisions.md)). Typst is a single static binary that compiles a template plus JSON data to a PDF in milliseconds, produces clean selectable text, and its templates are plain text that is easy to review and change.

- Package `packages/documents` (M6 ✅):
  - `templates/resume.typ` and `templates/cover-letter.typ` read their data with `json(sys.inputs.data)`; they use Typst's bundled fonts, so nothing else ships with them;
  - `src/render.ts` (`renderDocument(kind, data, { typst })`) writes the data JSON to a temp working directory, copies the template in beside it (Typst only reads files under its `--root`), runs `typst compile --root <dir> --input data=<file> <template> <out.pdf>`, and returns the PDF bytes plus the page count (`src/pdf.ts`). A compile error is a `TypstRenderError` with Typst's message;
  - `src/resume-data.ts` builds the render input from `Profile` plus `TailoredResume` (`buildResumeData`) and from a `CoverLetter` (`buildCoverLetterData`), copying names, titles, dates, companies and contact details from the profile by id; the model never produces those;
  - `src/typst.ts` pins the release (`TYPST_RELEASE`: 0.15.1 with the Linux arm64 asset's SHA-256) and finds the binary (`findTypst`: an explicit path, `TYPST_PATH`, the Lambda layer's `/opt/bin/typst`, `.local/tools/typst` in the repo, then `PATH`);
  - `src/sample.ts` holds a sample tailored resume and cover letter for the example profile, used by `ja render` and the tests.
- **Cloud:** a Lambda **layer** built at synth time (`apps/infra/lib/typst-layer.ts`): the pinned release is downloaded from GitHub, its checksum verified (Typst publishes no checksums; the pins were taken from two independent downloads on 2026-12-16), and the binary placed at `/opt/bin/typst`; the templates are copied into the function bundle (`JA_TEMPLATES_DIR`). The tailor and API functions carry the layer (D-025 replaces the container-image plan).
- **Local:** `brew install typst`, or put the binary at `.local/tools/typst`. `ja render` renders the sample resume and cover letter for the example profile into `.local/out/` for quick iteration on the templates; `ja tailor <jobId>` and `ja eval tailor` render real ones.
- **Tests:** `src/render.test.ts` renders the example profile, extracts the text from the PDF and asserts that the name, every selected bullet and every section heading are present in reading order and the page count is within the limit, which keeps the PDF genuinely ATS-parseable as the template changes. The suite skips itself when no Typst binary is found; CI installs the pinned release first.

## Cover letters

Plain text is the canonical format. It goes into textarea fields as is and is rendered to PDF (`templates/cover-letter.typ`, with the same header as the resume) for upload fields. When the form offers both, prefer the upload.

## Revisions

Every tailoring run creates a new immutable revision (`rev-<n>` in S3, a `DOC#` item in DynamoDB holding the structured resume, cover letter, answers, fidelity summary, page count, file keys, the provenance of each LLM step and the feedback it was produced from: [data-model.md](data-model.md#dynamodb-single-table)). Your edits in review create a new revision too, with `source: user`, `basedOn` the revision you edited and `edited` naming the parts you changed, so what was generated and what you changed are always distinguishable (that's how the edit rate is measured). Approval pins a revision, and the runner submits exactly that one.

## Answer bank

`profile/answers.yaml` (schema `AnswerBank`), canonical copy in S3.

- `answers[]`: an `id`, `match` phrases, the `answer`, and a `kind`. Keep `match` phrases specific enough not to catch unrelated questions. The matcher normalises case, punctuation and whitespace, matches whole words only ("intern" doesn't match "internal") and tolerates a plural on the phrase's last word ("salary expectation" matches "What are your salary expectations?"). Two matching entries with different answers make the question open rather than guessing. `ja eval answers` checks the committed cases against the example bank; `--real` checks them against yours.
- `eeo`: voluntary self-identification. Every value defaults to `decline`. Change these only if you want to disclose.
- **The learning loop:** when the pipeline meets a required question it can't answer safely, it creates an OpenQuestion. You answer it once in the web app; the API appends it to `answers.yaml` in S3 (a conditional write) and re-runs answering for waiting applications. `ja config pull` brings the new answers back to your local file.
