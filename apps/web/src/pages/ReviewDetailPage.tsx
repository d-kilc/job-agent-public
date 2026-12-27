import {
  attemptMayHaveSubmitted,
  profileSources,
  type AnswerValue,
  type ApplicationDetail,
  type ProfileSource,
} from "@job-agent/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useApi } from "../api/context.ts";
import { STATUS_LABEL, formatDateTime } from "../components/format.ts";
import { DownloadIcon, ExternalLinkIcon } from "../components/icons.tsx";
import { FitDetails, JobDescription, JobMeta, PostingLink } from "../components/job.tsx";
import {
  Badge,
  DetailHeader,
  EmptyLine,
  ErrorMessage,
  Loading,
  Section,
  StatusBadge,
} from "../components/ui.tsx";
import { ApplyByHand } from "./ApplyByHand.tsx";
import { AttentionPanel } from "./AttentionPanel.tsx";
import { ArtifactLink, PdfPreview } from "./artifacts.tsx";
import {
  COVER_LETTER_FIELD_ID,
  answerRowId,
  attentionFeedback,
  attentionFor,
  type AttentionTarget,
} from "./attention.ts";
import { AnswersEditor, CoverLetterEditor } from "./review-editors.tsx";
import { FidelityBadge, ResumeLines } from "./review-parts.tsx";
import { useRunnerActive } from "./runner-status.ts";
import { QUEUE_KEY, QUEUE_QUERY, sortQueue } from "./review-queue.ts";

const FEEDBACK_FIELD_ID = "regenerate-feedback";
const APPLY_BY_HAND_ID = "apply-by-hand";

/** Scrolls to an element and focuses it, or the first control inside it. */
function jumpTo(id: string): void {
  const element = document.getElementById(id);
  if (element === null) return;
  element.scrollIntoView({ block: "center" });
  const field = element.matches("input, textarea, select")
    ? element
    : element.querySelector<HTMLElement>("input, textarea, select");
  field?.focus({ preventScroll: true });
}

const EMPTY_SOURCES = new Map<string, ProfileSource>();

export function ReviewDetailPage() {
  const { jobId = "" } = useParams();
  const api = useApi();
  const detail = useQuery({
    queryKey: ["application", jobId],
    queryFn: () => api.getApplication(jobId),
  });
  const profile = useQuery({ queryKey: ["profile"], queryFn: () => api.getProfile() });
  const queue = useQuery({ queryKey: QUEUE_KEY, queryFn: () => api.listApplications(QUEUE_QUERY) });
  const sources = useMemo(
    () => (profile.data === undefined ? EMPTY_SOURCES : profileSources(profile.data.profile)),
    [profile.data],
  );
  const order = useMemo(
    () =>
      queue.data === undefined ? [] : sortQueue(queue.data.items).map((i) => i.application.jobId),
    [queue.data],
  );

  if (detail.isPending) return <Loading />;
  if (detail.isError) {
    return <ErrorMessage error={detail.error} prefix="Could not load the application" />;
  }
  return <Review key={jobId} detail={detail.data} sources={sources} order={order} />;
}

function Review({
  detail,
  sources,
  order,
}: {
  detail: ApplicationDetail;
  sources: Map<string, ProfileSource>;
  order: string[];
}) {
  const { job, application, revisions, questions: form, openQuestions } = detail;
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const latest = revisions.at(-1) ?? null;
  const questions = form?.questions ?? [];
  /** The form open under the decision buttons. */
  const [openForm, setForm] = useState<"none" | "skip" | "regenerate">("none");
  const [skipReason, setSkipReason] = useState("");
  const [feedback, setFeedback] = useState(application.feedback ?? "");
  // `?apply` opens it directly: the queue and the application page link here to finish one.
  const [params] = useSearchParams();
  const [packetOpen, setPacketOpen] = useState(params.has("apply"));
  const runnerActive = useRunnerActive();
  const lastAttempt = detail.attempts.at(-1);
  /** Once per job, ever: after an attempt that may have sent the form, you confirm it did not. */
  const mayHaveSubmitted = lastAttempt !== undefined && attemptMayHaveSubmitted(lastAttempt);
  const [confirmedNotSent, setConfirmedNotSent] = useState(false);
  const attention = useMemo(() => attentionFor(detail), [detail]);
  const flags = new Map(
    (attention?.items ?? []).flatMap((item) =>
      item.target.kind === "answer" ? [[item.target.key, item] as const] : [],
    ),
  );
  const waiting = openQuestions.map((question) => ({
    question,
    key: latest?.answers.find((a) => a.source === "open" && a.ref === question.id)?.key ?? null,
  }));

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["application", job.id] }),
      queryClient.invalidateQueries({ queryKey: ["applications"] }),
      queryClient.invalidateQueries({ queryKey: ["jobs"] }),
      queryClient.invalidateQueries({ queryKey: ["questions"] }),
    ]);
  const position = order.indexOf(job.id);
  const neighbour = (step: 1 | -1): string | null => {
    if (order.length === 0) return null;
    const index = position === -1 ? (step === 1 ? 0 : order.length - 1) : position + step;
    return order[index] ?? null;
  };
  const openPacket = () => {
    setPacketOpen(true);
    requestAnimationFrame(() => {
      document.getElementById(APPLY_BY_HAND_ID)?.scrollIntoView({ block: "start" });
    });
  };
  const goTo = (step: 1 | -1) => {
    const next = neighbour(step);
    if (next !== null) void navigate(`/review/${encodeURIComponent(next)}`);
  };
  /** After a decision the next item loads at once; the queue page when there is none. */
  const advance = async () => {
    await refresh();
    const next = order.find((id) => id !== job.id && order.indexOf(id) > position) ?? null;
    await navigate(next === null ? "/review" : `/review/${encodeURIComponent(next)}`);
  };

  const canDecide =
    application.status === "ready_for_review" || application.status === "needs_attention";
  const canApprove =
    canDecide &&
    latest !== null &&
    application.openQuestionIds.length === 0 &&
    (!mayHaveSubmitted || confirmedNotSent);
  const isApproved = application.status === "approved";
  const approve = useMutation({
    mutationFn: () =>
      api.approve(job.id, {
        revision: latest?.rev ?? 0,
        confirmNotSubmitted: mayHaveSubmitted && confirmedNotSent,
      }),
    onSuccess: advance,
  });
  const skip = useMutation({
    mutationFn: () =>
      api.skipApplication(job.id, skipReason.trim() === "" ? {} : { reason: skipReason.trim() }),
    onSuccess: advance,
  });
  const regenerate = useMutation({
    mutationFn: () => api.regenerate(job.id, { feedback: feedback.trim() }),
    onSuccess: advance,
  });
  /** Assisted mode: you applied from the packet by hand; one call approves and records it. */
  const appliedByHand = useMutation({
    mutationFn: () => api.appliedByHand(job.id, { revision: latest?.rev ?? 0 }),
    // From the approved list, go back to it rather than on to the next one to review.
    onSuccess: async () => {
      if (!isApproved) return advance();
      await refresh();
      await navigate("/review");
    },
  });
  const coverLetter = useMutation({
    mutationFn: (text: string) => api.putCoverLetter(job.id, { text }),
    onSuccess: refresh,
  });
  const answers = useMutation({
    mutationFn: (edits: { key: string; value: AnswerValue }[]) =>
      api.putAnswers(job.id, { answers: edits }),
    onSuccess: refresh,
  });
  const busy =
    approve.isPending || skip.isPending || regenerate.isPending || appliedByHand.isPending;

  const fix = (target: AttentionTarget) => {
    if (target.kind === "answer") jumpTo(answerRowId(target.key));
    if (target.kind === "cover_letter") jumpTo(COVER_LETTER_FIELD_ID);
  };
  /** Opens the feedback form with the flagged lines filled in, unless you already wrote some. */
  const regenerateFlagged = () => {
    if (feedback.trim() === "" || feedback === application.feedback) {
      setFeedback(attentionFeedback(attention?.items ?? []));
    }
    setForm("regenerate");
    requestAnimationFrame(() => {
      jumpTo(FEEDBACK_FIELD_ID);
    });
  };
  const openCount = application.openQuestionIds.length;
  /** Why Approve is disabled, said on the page rather than in a tooltip. */
  const blocked =
    latest === null
      ? "There are no documents to approve yet."
      : openCount > 0
        ? `Answer the ${openCount === 1 ? "open question" : `${String(openCount)} open questions`} to approve.`
        : null;
  const failures = [
    { mutation: approve, prefix: "Approve failed" },
    { mutation: skip, prefix: "Skip failed" },
    { mutation: regenerate, prefix: "Regenerate failed" },
    { mutation: appliedByHand, prefix: "Could not record it" },
  ];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      switch (event.key) {
        case "a":
          if (canApprove && !busy) approve.mutate();
          break;
        case "s":
          if (canDecide) setForm("skip");
          break;
        case "r":
          if (canDecide) setForm("regenerate");
          break;
        case "j":
          goTo(1);
          break;
        case "k":
          goTo(-1);
          break;
        default:
          return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  });

  return (
    <div className="max-lg:pb-32">
      <DetailHeader
        crumbs={
          <>
            <Link to="/review" className="link">
              ← Review queue
            </Link>
            {position !== -1 && (
              <span className="text-ink-muted tabular-nums">
                {position + 1} of {order.length}
              </span>
            )}
            <Link to={`/applications/${encodeURIComponent(job.id)}`} className="link ml-auto">
              History and emails
            </Link>
          </>
        }
        title={job.title}
        meta={<JobMeta job={job} />}
        badges={<StatusBadge status={application.status} />}
        actions={
          <>
            <PostingLink job={job} />
            <a href={job.applyUrl} target="_blank" rel="noopener noreferrer" className="btn">
              Application form
              <ExternalLinkIcon />
            </a>
          </>
        }
      />

      <AttentionPanel
        attention={attention}
        openQuestions={waiting}
        onAnswer={(key) => {
          jumpTo(answerRowId(key));
        }}
        onFix={fix}
        onRegenerate={regenerateFlagged}
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:items-start">
        <div className="space-y-4">
          {packetOpen && latest !== null && (
            <div id={APPLY_BY_HAND_ID} className="scroll-mt-20">
              <ApplyByHand
                detail={detail}
                revision={latest}
                questions={questions}
                canFinish={
                  (canApprove || (isApproved && latest.rev === application.approvedRevision)) &&
                  !busy
                }
                runnerMaySend={isApproved && runnerActive === true}
                onApplied={() => {
                  appliedByHand.mutate();
                }}
                onClose={() => {
                  setPacketOpen(false);
                }}
              />
            </div>
          )}
          <Section title="Fit">
            <FitDetails fit={application.fit} />
          </Section>
          <JobDescription posting={detail.posting} />

          {latest === null ? (
            <Section title="Documents">
              <EmptyLine>Nothing has been generated yet.</EmptyLine>
            </Section>
          ) : (
            <>
              <Section
                title="Resume"
                actions={
                  <div className="flex flex-wrap items-center gap-2">
                    <FidelityBadge fidelity={latest.fidelity} />
                    {latest.files.resumePdf !== null && (
                      <>
                        <ArtifactLink
                          objectKey={latest.files.resumePdf}
                          disposition="inline"
                          className="btn"
                        >
                          Open <ExternalLinkIcon />
                        </ArtifactLink>
                        <ArtifactLink
                          objectKey={latest.files.resumePdf}
                          disposition="attachment"
                          className="btn"
                        >
                          <DownloadIcon /> Download resume
                        </ArtifactLink>
                      </>
                    )}
                  </div>
                }
              >
                {latest.files.resumePdf !== null && (
                  <PdfPreview objectKey={latest.files.resumePdf} title="Resume PDF" />
                )}
                <details className="mt-3 text-sm">
                  <summary className="cursor-pointer text-ink-muted">
                    Where each line came from
                  </summary>
                  <div className="mt-3">
                    <ResumeLines resume={latest.resume} sources={sources} />
                  </div>
                </details>
              </Section>

              <Section
                title="Cover letter"
                actions={
                  latest.files.coverLetterPdf !== null && (
                    <ArtifactLink
                      objectKey={latest.files.coverLetterPdf}
                      disposition="attachment"
                      className="btn"
                    >
                      <DownloadIcon /> Download cover letter
                    </ArtifactLink>
                  )
                }
              >
                {latest.coverLetter === null ? (
                  <EmptyLine>This application doesn&apos;t ask for a cover letter.</EmptyLine>
                ) : (
                  <CoverLetterEditor
                    key={latest.rev}
                    revision={latest}
                    sources={sources}
                    editable={canDecide}
                    saving={coverLetter.isPending}
                    error={coverLetter.isError ? coverLetter.error : null}
                    onSave={(text) => {
                      coverLetter.mutate(text);
                    }}
                  />
                )}
              </Section>

              <Section title="Answers">
                {latest.answers.length === 0 ? (
                  <EmptyLine>No form questions are known for this posting yet.</EmptyLine>
                ) : (
                  <AnswersEditor
                    key={latest.rev}
                    revision={latest}
                    questions={questions}
                    sources={sources}
                    flags={flags}
                    editable={canDecide}
                    saving={answers.isPending}
                    error={answers.isError ? answers.error : null}
                    onSave={(edits) => {
                      answers.mutate(edits);
                    }}
                  />
                )}
              </Section>
            </>
          )}
        </div>

        <div className="space-y-4 lg:sticky lg:top-18">
          <Section title="Decision">
            {isApproved && (
              <p className="mb-3 text-sm text-ink-soft">
                {runnerActive === true
                  ? "Approved. The runner will send it."
                  : "Approved, but not sent yet. To send it yourself, use Apply by hand."}
              </p>
            )}
            {!canDecide && !isApproved && (
              <p className="text-sm text-ink-muted">
                {STATUS_LABEL[application.status]}: nothing to decide here.
              </p>
            )}
            {canDecide && mayHaveSubmitted && (
              <div className="mb-3 rounded-lg border border-warning-line bg-warning-soft p-3 text-sm text-warning">
                <p>
                  The last runner attempt may have sent this application. Check the employer&apos;s
                  site and your email before approving it again.
                </p>
                <label className="mt-2 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={confirmedNotSent}
                    onChange={(event) => {
                      setConfirmedNotSent(event.target.checked);
                    }}
                  />
                  I checked: it was not sent
                </label>
              </div>
            )}
            {canDecide && blocked !== null && (
              <p className="mb-3 text-sm text-ink-muted">{blocked}</p>
            )}
            {canDecide && (
              // On phones the three decisions stay in reach at the bottom of the screen, except while
              // you apply by hand: there they would cover the Copy buttons.
              <div
                className={`grid grid-cols-3 gap-2 ${packetOpen ? "" : "max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-30 max-lg:border-t max-lg:border-line max-lg:bg-surface max-lg:px-4 max-lg:pt-3 max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]"}`}
              >
                {runnerActive === false && (
                  <p className="col-span-3 text-sm text-ink-muted">
                    Approve doesn&apos;t send anything yet. To apply now, use Apply by hand.
                  </p>
                )}
                <button
                  type="button"
                  className="btn btn-primary lg:col-span-3"
                  disabled={!canApprove || busy}
                  onClick={() => {
                    approve.mutate();
                  }}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="btn px-2 lg:col-span-2"
                  disabled={busy}
                  aria-expanded={openForm === "regenerate"}
                  onClick={() => {
                    setForm(openForm === "regenerate" ? "none" : "regenerate");
                  }}
                >
                  Regenerate
                </button>
                <button
                  type="button"
                  className="btn px-2"
                  disabled={busy}
                  aria-expanded={openForm === "skip"}
                  onClick={() => {
                    setForm(openForm === "skip" ? "none" : "skip");
                  }}
                >
                  Skip
                </button>
              </div>
            )}
            {canDecide && openForm === "regenerate" && (
              <form
                className="my-3 space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (feedback.trim() !== "") regenerate.mutate();
                }}
              >
                <label className="block text-sm">
                  <span className="label">What should change?</span>
                  <textarea
                    id={FEEDBACK_FIELD_ID}
                    className="field w-full"
                    rows={6}
                    maxLength={2000}
                    autoFocus
                    value={feedback}
                    onChange={(event) => {
                      setFeedback(event.target.value);
                    }}
                  />
                </label>
                <p className="text-sm text-ink-muted">
                  This rewrites the resume, cover letter and answers. Your edits here are replaced.
                </p>
                <button
                  type="submit"
                  className="btn btn-primary w-full"
                  disabled={busy || feedback.trim() === ""}
                >
                  Regenerate with this feedback
                </button>
              </form>
            )}
            {canDecide && openForm === "skip" && (
              <form
                className="my-3 space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  skip.mutate();
                }}
              >
                <label className="block text-sm">
                  <span className="label">Why skip it? (optional)</span>
                  <input
                    className="field w-full"
                    maxLength={500}
                    autoFocus
                    value={skipReason}
                    onChange={(event) => {
                      setSkipReason(event.target.value);
                    }}
                  />
                </label>
                <p className="text-sm text-ink-muted">
                  You can&apos;t undo this. The company stays in your list.
                </p>
                <button type="submit" className="btn btn-danger w-full" disabled={busy}>
                  Skip this job for good
                </button>
              </form>
            )}
            {(canDecide || isApproved) && latest !== null && (
              <button
                type="button"
                className={`btn w-full lg:mt-2 ${isApproved ? "btn-primary" : ""}`}
                aria-expanded={packetOpen}
                onClick={() => {
                  if (packetOpen) setPacketOpen(false);
                  else openPacket();
                }}
              >
                Apply by hand
              </button>
            )}
            {failures.map(
              ({ mutation, prefix }) =>
                mutation.isError && (
                  <div key={prefix} className="mt-3">
                    <ErrorMessage error={mutation.error} prefix={prefix} />
                  </div>
                ),
            )}
            <div className="mt-3 grid grid-cols-2 gap-2 border-t border-line pt-3">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={neighbour(-1) === null}
                onClick={() => {
                  goTo(-1);
                }}
              >
                ← Previous
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={neighbour(1) === null}
                onClick={() => {
                  goTo(1);
                }}
              >
                Next →
              </button>
            </div>
            <p className="mt-2 hidden text-center text-xs text-ink-muted lg:block">
              Keys: a approve · s skip · r regenerate · j/k next/previous
            </p>
          </Section>

          <Section title="Versions">
            {revisions.length === 0 ? (
              <EmptyLine>None yet.</EmptyLine>
            ) : (
              <ol className="space-y-2 text-sm">
                {[...revisions].reverse().map((revision) => (
                  <li key={revision.rev} className="flex flex-wrap items-center gap-2">
                    <span className="font-medium tabular-nums">#{revision.rev}</span>
                    <Badge tone={revision.source === "user" ? "neutral" : "info"}>
                      {revision.source === "user"
                        ? `You edited ${revision.edited.map((part) => part.replace(/_/g, " ")).join(" + ")}`
                        : revision.feedback === null
                          ? "Generated"
                          : "Regenerated"}
                    </Badge>
                    <span className="text-ink-muted">{formatDateTime(revision.createdAt)}</span>
                  </li>
                ))}
              </ol>
            )}
          </Section>
        </div>
      </div>
    </div>
  );
}
