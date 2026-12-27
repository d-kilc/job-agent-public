import { JobId, downloadFileName } from "@job-agent/core";
import type { ConfigLoader, Store } from "@job-agent/store";

const DOCUMENT_KEY = /^jobs\/([^/]+)\/([^/]+)\/([^/]+)\/rev-\d+\/(resume|cover-letter)\.pdf$/;

/**
 * The Content-Disposition for a presigned URL. A revision's PDFs are stored as `resume.pdf` and
 * `cover-letter.pdf`; the browser saves them as `First_Last_Job_Title.pdf`. The name has to come
 * from the response, because browsers ignore a link's `download` name for another origin. It is
 * plain ASCII by construction, so it can't break out of the header.
 */
export async function contentDisposition(
  deps: { store: Pick<Store, "jobs">; config: Pick<ConfigLoader, "load"> },
  key: string,
  disposition: "inline" | "attachment",
): Promise<string | undefined> {
  const plain = disposition === "attachment" ? "attachment" : undefined;
  const match = DOCUMENT_KEY.exec(key);
  if (match === null) return plain;
  const [, ats = "", token = "", externalId = "", file] = match;
  const jobId = JobId.safeParse(`${ats}:${token}:${externalId}`);
  if (!jobId.success) return plain;
  // A readable name is a nicety: an unreadable profile must not stop you opening the PDF.
  const [job, profile] = await Promise.all([
    deps.store.jobs.get(jobId.data),
    deps.config.load("profile").catch(() => null),
  ]);
  if (job === null || profile === null) return plain;
  const kind = file === "resume" ? "resume" : "cover_letter";
  return `${disposition}; filename="${downloadFileName(profile.value, job.title, kind)}"`;
}
