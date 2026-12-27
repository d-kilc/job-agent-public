import type { ApplicationDetail, DocumentRevision, FormQuestion } from "@job-agent/core";
import { useState, type ReactNode } from "react";
import { copyText } from "../components/clipboard.ts";
import { DownloadIcon, ExternalLinkIcon } from "../components/icons.tsx";
import { Section } from "../components/ui.tsx";
import { ArtifactLink } from "./artifacts.tsx";
import { buildPacket } from "./packet.ts";

/** Shown where you pressed Copy when the browser refused: the text, selected and ready to copy. */
function CopyYourself({ text }: { text: string }): ReactNode {
  return (
    <div className="mb-2">
      <p role="alert" className="mb-1 text-danger">
        Your browser blocked copying. The text is selected below: press and hold it, or press Ctrl+C
        or ⌘C.
      </p>
      <textarea
        readOnly
        aria-label="Text to copy"
        className="field w-full"
        rows={5}
        value={text}
        ref={(field) => {
          field?.focus({ preventScroll: true });
          field?.setSelectionRange(0, field.value.length);
        }}
      />
    </div>
  );
}

/** Assisted mode: everything the form needs, ready to copy, then one button to record it. */
export function ApplyByHand({
  detail,
  revision,
  questions,
  canFinish,
  runnerMaySend,
  onApplied,
  onClose,
}: {
  detail: ApplicationDetail;
  revision: DocumentRevision;
  questions: readonly FormQuestion[];
  canFinish: boolean;
  /** The runner is active and this is approved, so it could send the same application. */
  runnerMaySend: boolean;
  onApplied: () => void;
  onClose: () => void;
}) {
  const packet = buildPacket(detail.job, revision, questions);
  const [copied, setCopied] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const copy = async (what: string, text: string) => {
    const ok = await copyText(text);
    setCopied(ok ? what : null);
    setFailed(ok ? null : what);
  };
  const unanswered = new Set(revision.answers.filter((a) => a.source === "open").map((a) => a.key));
  const { resumePdf, coverLetterPdf } = revision.files;
  return (
    <Section
      title="Apply by hand"
      actions={
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      }
    >
      {runnerMaySend && (
        <p className="mb-4 rounded-lg border border-warning-line bg-warning-soft p-3 text-sm text-warning">
          The runner can send this one at any time. To send it yourself, first turn off Submissions
          in Settings, so it isn&apos;t sent twice.
        </p>
      )}
      <ol className="space-y-5 text-sm">
        <li>
          <h3 className="mb-2 font-semibold">1. Open the form and get the files</h3>
          <div className="flex flex-wrap gap-2">
            <a href={detail.job.applyUrl} target="_blank" rel="noopener noreferrer" className="btn">
              Open the form <ExternalLinkIcon />
            </a>
            {resumePdf !== null && (
              <ArtifactLink objectKey={resumePdf} disposition="attachment" className="btn">
                <DownloadIcon /> Resume
              </ArtifactLink>
            )}
            {coverLetterPdf !== null && (
              <ArtifactLink objectKey={coverLetterPdf} disposition="attachment" className="btn">
                <DownloadIcon /> Cover letter
              </ArtifactLink>
            )}
          </div>
        </li>
        <li>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">2. Copy the answers</h3>
            <button
              type="button"
              className="btn"
              onClick={() => {
                void copy("all", packet.text);
              }}
            >
              {copied === "all" ? "Copied everything" : "Copy everything"}
            </button>
          </div>
          {failed === "all" && <CopyYourself text={packet.text} />}
          <ul className="divide-y divide-line rounded-lg border border-line">
            {packet.lines.map((line) => (
              <li key={line.key} className="flex items-start justify-between gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-ink-muted">{line.label}</p>
                  {failed === line.key ? (
                    <CopyYourself text={line.value} />
                  ) : (
                    <p className="whitespace-pre-wrap text-ink">
                      {line.value ||
                        (unanswered.has(line.key) ? "Needs your answer" : "Leave blank")}
                    </p>
                  )}
                </div>
                {line.value !== "" && (
                  <button
                    type="button"
                    className="btn shrink-0"
                    aria-label={`Copy: ${line.label}`}
                    onClick={() => {
                      void copy(line.key, line.value);
                    }}
                  >
                    {copied === line.key ? "Copied" : "Copy"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </li>
        <li>
          <h3 className="mb-2 font-semibold">3. Record it once you&apos;ve sent the form</h3>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!canFinish}
            onClick={onApplied}
          >
            I applied: mark as submitted
          </button>
          {!canFinish && (
            <p className="mt-2 text-ink-muted">Finish the items under Decision first.</p>
          )}
        </li>
      </ol>
    </Section>
  );
}
