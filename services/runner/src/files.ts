import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";

export interface Transfer {
  /** Downloads a presigned GET URL to `dest`. */
  download(url: string, dest: string): Promise<void>;
  /** Uploads a local file to a presigned PUT URL with the content type it was signed for. */
  upload(url: string, file: string, contentType: string): Promise<void>;
}

export function createTransfer(fetchImpl: typeof fetch = fetch): Transfer {
  return {
    download: async (url, dest) => {
      const response = await fetchImpl(url);
      if (!response.ok || response.body === null) {
        throw new Error(`download failed with HTTP ${String(response.status)}`);
      }
      await pipeline(
        Readable.fromWeb(response.body as unknown as NodeReadableStream),
        createWriteStream(dest),
      );
    },
    upload: async (url, file, contentType) => {
      const body = await readFile(file);
      const response = await fetchImpl(url, {
        method: "PUT",
        headers: { "content-type": contentType },
        body,
      });
      if (!response.ok) throw new Error(`upload failed with HTTP ${String(response.status)}`);
    },
  };
}

/** A fresh directory for one attempt's documents and evidence, removed afterwards. */
export async function withTempDir<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "job-agent-runner-"));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
