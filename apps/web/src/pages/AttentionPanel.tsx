import type { OpenQuestion } from "@job-agent/core";
import { Link } from "react-router";
import { AlertIcon, CheckIcon } from "../components/icons.tsx";
import { Badge } from "../components/ui.tsx";
import type { Attention, AttentionItem, AttentionTarget } from "./attention.ts";

const FIX_LABEL: Record<Exclude<AttentionTarget["kind"], "regenerate">, string> = {
  answer: "Edit answer",
  cover_letter: "Edit cover letter",
};

/**
 * What is stopping this application, line by line, each with the button that fixes it. Shown at
 * the top of the review page for held applications and for ones waiting on an answer.
 */
export function AttentionPanel({
  attention,
  openQuestions,
  onAnswer,
  onFix,
  onRegenerate,
}: {
  attention: Attention | null;
  openQuestions: readonly { question: OpenQuestion; key: string | null }[];
  onAnswer: (key: string) => void;
  onFix: (target: AttentionTarget) => void;
  onRegenerate: () => void;
}) {
  if (attention === null && openQuestions.length === 0) return null;
  const items = attention?.items ?? [];
  const pending = items.filter((item) => !item.handled);
  const needsRegenerate = pending.some((item) => item.target.kind === "regenerate");
  const editable = pending.some((item) => item.target.kind !== "regenerate");
  const count = pending.length + openQuestions.length;
  const allHandled = items.length > 0 && pending.length === 0;
  const waiting =
    openQuestions.length === 1
      ? "1 question needs your answer"
      : `${String(openQuestions.length)} questions need your answer`;

  return (
    <section
      aria-labelledby="attention-title"
      className="card mb-4 overflow-hidden border-warning-line"
    >
      <div className="flex gap-3 bg-warning-soft p-4 sm:px-5">
        <AlertIcon className="mt-0.5 shrink-0 text-warning" />
        <div className="min-w-0 flex-1">
          <h2 id="attention-title" className="font-semibold text-ink">
            {attention?.title ?? waiting}
          </h2>
          <p className="mt-0.5 text-sm text-ink-soft">
            {attention?.explanation ??
              "Only you can answer these. Everything else is ready to review."}
          </p>
        </div>
        {count > 0 && (
          <span className="shrink-0 text-sm font-medium text-warning">{count} to fix</span>
        )}
      </div>

      <div className="space-y-4 p-4 sm:p-5">
        {attention !== null && attention.steps.length > 0 && (
          <ol className="list-decimal space-y-1 pl-5 text-sm text-ink-soft">
            {attention.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        )}
        {typeof attention?.evidence === "string" && (
          <p className="text-sm text-ink-muted">What the runner recorded: {attention.evidence}</p>
        )}

        {openQuestions.length > 0 && (
          <div>
            {attention !== null && <h3 className="mb-2 text-sm font-semibold">{waiting}</h3>}
            <ul className="divide-y divide-line rounded-lg border border-line">
              {openQuestions.map(({ question, key }) => (
                <li
                  key={question.id}
                  className="flex flex-col gap-2 p-3 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                >
                  <span className="font-medium text-ink">{question.label}</span>
                  {key !== null && (
                    <button
                      type="button"
                      className="btn shrink-0"
                      onClick={() => {
                        onAnswer(key);
                      }}
                    >
                      Answer
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-sm text-ink-muted">
              Asked by other employers too?{" "}
              <Link to="/questions" className="link">
                Answer once for every application
              </Link>
            </p>
          </div>
        )}

        {items.length > 0 && (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {items.map((item) => (
              <Item key={item.id} item={item} onFix={onFix} />
            ))}
          </ul>
        )}

        {needsRegenerate && (
          <div className="flex flex-col gap-3 text-sm sm:flex-row sm:items-center sm:justify-between">
            <p className="text-ink-muted">
              The resume can&apos;t be edited by hand. Regenerating rewrites every document
              {editable ? ", so do it before you edit anything else." : ", including your edits."}
            </p>
            <button type="button" className="btn shrink-0" onClick={onRegenerate}>
              Regenerate with these notes
            </button>
          </div>
        )}
        {allHandled ? (
          <p role="status" className="flex items-center gap-2 text-sm font-medium text-success">
            <CheckIcon className="shrink-0" />
            {openQuestions.length > 0
              ? "You changed everything that was flagged. Answer the questions above to approve."
              : "You changed everything that was flagged. Approve it when you're happy."}
          </p>
        ) : (
          items.length > 0 &&
          items.some((item) => item.reasons.length > 0) && (
            <p className="text-sm text-ink-muted">
              True as written? You don&apos;t have to change it: approving accepts the wording.
            </p>
          )
        )}
      </div>
    </section>
  );
}

function Item({ item, onFix }: { item: AttentionItem; onFix: (target: AttentionTarget) => void }) {
  const { target } = item;
  return (
    <li className="flex flex-col gap-3 p-3 text-sm sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="min-w-0 space-y-1.5">
        <p className="flex flex-wrap items-center gap-2">
          <Badge tone={item.handled ? "success" : "warning"}>
            {item.handled ? "Changed" : item.problem}
          </Badge>
          <span className="font-medium text-ink">{item.where}</span>
        </p>
        {!item.handled && item.quote !== null && (
          <blockquote className="line-clamp-4 border-l-2 border-warning-line pl-3 text-ink-soft">
            {item.quote}
          </blockquote>
        )}
        {!item.handled &&
          item.reasons.map((reason) => (
            <p key={reason} className="text-ink-muted">
              {reason}
            </p>
          ))}
      </div>
      {!item.handled && target.kind !== "regenerate" && (
        <button
          type="button"
          className="btn shrink-0"
          onClick={() => {
            onFix(target);
          }}
        >
          {FIX_LABEL[target.kind]}
        </button>
      )}
    </li>
  );
}
