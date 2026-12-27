import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { pdfPageCount } from "./pdf.ts";
import {
  CoverLetterRenderInput,
  ResumeRenderInput,
  type CoverLetterRenderInput as CoverLetterData,
  type ResumeRenderInput as ResumeData,
} from "./resume-data.ts";
import { TypstNotFoundError, findTypst } from "./typst.ts";

const run = promisify(execFile);

export type DocumentKind = "resume" | "cover_letter";

export const TEMPLATE_FILES: Readonly<Record<DocumentKind, string>> = {
  resume: "resume.typ",
  cover_letter: "cover-letter.typ",
};

/** The templates directory: `JA_TEMPLATES_DIR` (set by the Lambda bundle), else the package's. */
export function templatesDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const fromEnv = env.JA_TEMPLATES_DIR;
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  return fileURLToPath(new URL("../templates/", import.meta.url));
}

export interface RenderOptions {
  /** Path to the typst binary; found with `findTypst()` when omitted. */
  typst?: string;
  templatesDir?: string;
  timeoutMs?: number;
}

export interface RenderResult {
  pdf: Uint8Array;
  pages: number;
}

export class TypstRenderError extends Error {
  readonly kind: DocumentKind;
  readonly stderr: string;
  constructor(kind: DocumentKind, stderr: string) {
    super(`typst failed to render the ${kind}: ${stderr.split("\n")[0] ?? ""}`);
    this.name = "TypstRenderError";
    this.kind = kind;
    this.stderr = stderr;
  }
}

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Compiles one document: the data is written as JSON into a fresh temp directory next to a copy
 * of the template, Typst runs with that directory as its root (it reads nothing else) and only
 * its embedded fonts, and the PDF bytes come back with the page count.
 */
export async function renderDocument(
  kind: "resume",
  data: ResumeData,
  options?: RenderOptions,
): Promise<RenderResult>;
export async function renderDocument(
  kind: "cover_letter",
  data: CoverLetterData,
  options?: RenderOptions,
): Promise<RenderResult>;
export async function renderDocument(
  kind: DocumentKind,
  data: ResumeData | CoverLetterData,
  options: RenderOptions = {},
): Promise<RenderResult> {
  const typst = options.typst ?? findTypst();
  if (typst === null) throw new TypstNotFoundError();
  const validated =
    kind === "resume" ? ResumeRenderInput.parse(data) : CoverLetterRenderInput.parse(data);
  const dir = await mkdtemp(join(tmpdir(), "ja-render-"));
  try {
    const template = await readFile(
      join(options.templatesDir ?? templatesDir(), TEMPLATE_FILES[kind]),
      "utf8",
    );
    await writeFile(join(dir, "main.typ"), template);
    await writeFile(join(dir, "data.json"), JSON.stringify(validated));
    const out = join(dir, "out.pdf");
    try {
      await run(
        typst,
        [
          "compile",
          "--root",
          dir,
          "--ignore-system-fonts",
          "--input",
          "data=/data.json",
          join(dir, "main.typ"),
          out,
        ],
        {
          timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          env: { ...process.env, TYPST_UPDATE_CHECK: "0" },
        },
      );
    } catch (error) {
      const stderr =
        typeof error === "object" && error !== null && "stderr" in error
          ? String(error.stderr)
          : error instanceof Error
            ? error.message
            : String(error);
      throw new TypstRenderError(kind, stderr);
    }
    const pdf = new Uint8Array(await readFile(out));
    return { pdf, pages: await pdfPageCount(pdf) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
