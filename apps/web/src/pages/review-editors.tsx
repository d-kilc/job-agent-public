import {
  coverLetterText,
  wordCount,
  type AnswerValue,
  type DocumentRevision,
  type FormQuestion,
  type ProfileSource,
} from "@job-agent/core";
import { useState } from "react";
import { SafeHtml } from "../components/SafeHtml.tsx";
import { ErrorMessage } from "../components/ui.tsx";
import { COVER_LETTER_FIELD_ID, answerRowId, type AttentionItem } from "./attention.ts";
import { answerText } from "./packet.ts";
import { AnswerInput, SourceBadge, SourcedLine } from "./review-parts.tsx";

/** Why a line was flagged, next to the field that fixes it. */
function FlagNote({ item }: { item: AttentionItem | undefined }) {
  if (item === undefined || item.handled) return null;
  return (
    <p className="text-sm text-warning">
      {item.problem}
      {item.reasons.length > 0 ? `: ${item.reasons.join(" ")}` : ""}
    </p>
  );
}

export function CoverLetterEditor({
  revision,
  sources,
  editable,
  saving,
  error,
  onSave,
}: {
  revision: DocumentRevision;
  sources: Map<string, ProfileSource>;
  editable: boolean;
  saving: boolean;
  error: unknown;
  onSave: (text: string) => void;
}) {
  const original = revision.coverLetter === null ? "" : coverLetterText(revision.coverLetter);
  const [text, setText] = useState(original);
  const dirty = text.trim() !== original.trim();
  return (
    <div className="space-y-3">
      <label
        className="flex items-baseline justify-between text-sm"
        htmlFor={COVER_LETTER_FIELD_ID}
      >
        <span className="label">Cover letter text</span>
        <span className="text-ink-muted tabular-nums">{wordCount(text)} words</span>
      </label>
      <textarea
        id={COVER_LETTER_FIELD_ID}
        className="field w-full leading-relaxed"
        rows={14}
        value={text}
        readOnly={!editable}
        maxLength={6000}
        onChange={(event) => {
          setText(event.target.value);
        }}
      />
      {editable && dirty && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving || text.trim() === ""}
            onClick={() => {
              onSave(text);
            }}
          >
            Save cover letter
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setText(original);
            }}
          >
            Discard changes
          </button>
        </div>
      )}
      {error !== null && <ErrorMessage error={error} prefix="Could not save the cover letter" />}
      {revision.coverLetter?.paragraphs.some((p) => p.sourceIds.length > 0) === true && (
        <details className="text-sm">
          <summary className="cursor-pointer text-ink-muted">
            Where each paragraph came from
          </summary>
          <div className="mt-3 space-y-3">
            {revision.coverLetter.paragraphs.map((paragraph, index) => (
              <SourcedLine key={String(index)} line={paragraph} sources={sources} as="p" />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

export function AnswersEditor({
  revision,
  questions,
  sources,
  flags,
  editable,
  saving,
  error,
  onSave,
}: {
  revision: DocumentRevision;
  questions: readonly FormQuestion[];
  sources: Map<string, ProfileSource>;
  /** What the checks flagged, by question key. */
  flags: ReadonlyMap<string, AttentionItem>;
  editable: boolean;
  saving: boolean;
  error: unknown;
  onSave: (edits: { key: string; value: AnswerValue }[]) => void;
}) {
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const [draft, setDraft] = useState<Map<string, AnswerValue>>(new Map());
  const edits = [...draft.entries()]
    .filter(([key, value]) => {
      const saved = revision.answers.find((a) => a.key === key)?.value ?? null;
      return JSON.stringify(saved) !== JSON.stringify(value);
    })
    .map(([key, value]) => ({ key, value }));
  return (
    <div>
      <ul className="divide-y divide-line">
        {revision.answers.map((answer) => {
          const question = byKey.get(answer.key);
          const value = draft.has(answer.key) ? (draft.get(answer.key) ?? null) : answer.value;
          const rowId = answerRowId(answer.key);
          const fieldId = `${rowId}-field`;
          const letter =
            question?.category === "cover_letter" &&
            revision.coverLetter !== null &&
            answer.value === coverLetterText(revision.coverLetter);
          const readOnly =
            letter || question === undefined || !editable || question.category === "resume";
          const label = (
            <>
              {question?.label ?? answer.key}
              {question?.required === true && <span className="text-danger"> *</span>}
            </>
          );
          return (
            <li key={answer.key} id={rowId} className="scroll-mt-20 space-y-2 py-4 first:pt-0">
              <div className="flex items-start justify-between gap-3">
                {readOnly ? (
                  <span className="text-sm font-medium text-ink">{label}</span>
                ) : (
                  <label
                    htmlFor={fieldId}
                    id={`${fieldId}-label`}
                    className="min-w-0 text-sm font-medium text-ink"
                  >
                    {label}
                  </label>
                )}
                <SourceBadge source={answer.source} />
              </div>
              {(question?.description ?? "") !== "" && (
                <SafeHtml html={question?.description ?? ""} className="prose-job text-sm" />
              )}
              {readOnly ? (
                <p className="text-sm whitespace-pre-wrap text-ink-soft">
                  {letter
                    ? "Same text as the cover letter above."
                    : answerText(value, question) || "Left blank"}
                </p>
              ) : (
                <AnswerInput
                  id={fieldId}
                  question={question}
                  value={value}
                  onChange={(next) => {
                    setDraft((current) => new Map(current).set(answer.key, next));
                  }}
                />
              )}
              <FlagNote item={flags.get(answer.key)} />
              {!letter && answer.sourceIds.length > 0 && (
                <details className="text-xs text-ink-muted">
                  <summary className="cursor-pointer">Based on your profile</summary>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {answer.sourceIds.map((id) => (
                      <li key={id}>{sources.get(id)?.text ?? `${id} (not in the profile)`}</li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          );
        })}
      </ul>
      {editable && edits.length > 0 && (
        <div className="sticky bottom-20 z-10 -mx-1 flex items-center gap-2 rounded-lg border border-line bg-surface p-2 shadow-lg lg:bottom-4">
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving}
            onClick={() => {
              onSave(edits);
            }}
          >
            Save answers
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setDraft(new Map());
            }}
          >
            Discard
          </button>
          <span className="ml-auto pr-2 text-sm whitespace-nowrap text-ink-muted">
            {edits.length} changed
          </span>
        </div>
      )}
      {error !== null && <ErrorMessage error={error} prefix="Could not save the answers" />}
    </div>
  );
}
