export { pdfPageCount, pdfText, pdfTitle } from "./pdf.ts";
export {
  TEMPLATE_FILES,
  TypstRenderError,
  renderDocument,
  templatesDir,
  type DocumentKind,
  type RenderOptions,
  type RenderResult,
} from "./render.ts";
export {
  CoverLetterRenderInput,
  RenderContact,
  ResumeRenderInput,
  UnknownIdError,
  buildContact,
  buildCoverLetterData,
  buildResumeData,
  coverLetterFileName,
  displayUrl,
  documentTitle,
  formatLetterDate,
  formatPeriod,
  formatYearMonth,
} from "./resume-data.ts";
export {
  LAYER_TYPST_PATH,
  TYPST_RELEASE,
  TypstNotFoundError,
  findRepoRoot,
  findTypst,
  type FindTypstOptions,
} from "./typst.ts";
export { SAMPLE_COVER_LETTER, SAMPLE_TAILORED_RESUME } from "./sample.ts";
