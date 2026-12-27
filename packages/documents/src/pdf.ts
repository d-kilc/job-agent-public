import { extractText, getDocumentProxy, getMeta } from "unpdf";

/** pdf.js takes ownership of the buffer it is given, so every call works on a copy. */
function copy(pdf: Uint8Array): Uint8Array {
  return new Uint8Array(pdf);
}

export async function pdfPageCount(pdf: Uint8Array): Promise<number> {
  const doc = await getDocumentProxy(copy(pdf));
  return doc.numPages;
}

/** The PDF's text in reading order, pages joined; what an ATS parser sees. */
export async function pdfText(pdf: Uint8Array): Promise<string> {
  const { text } = await extractText(copy(pdf), { mergePages: true });
  return text;
}

export async function pdfTitle(pdf: Uint8Array): Promise<string | null> {
  const { info } = await getMeta(copy(pdf));
  const title: unknown = (info as unknown as Record<string, unknown>).Title;
  return typeof title === "string" && title !== "" ? title : null;
}
