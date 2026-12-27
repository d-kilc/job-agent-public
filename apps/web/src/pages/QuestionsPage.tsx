import type { AnswerValue, FormQuestion, OpenQuestion, OpenQuestionStatus } from "@job-agent/core";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useApi } from "../api/context.ts";
import { formatDateTime } from "../components/format.ts";
import { SafeHtml } from "../components/SafeHtml.tsx";
import { Badge, EmptyNote, ErrorMessage, Loading, PageHeader, Section } from "../components/ui.tsx";
import { AnswerInput } from "./review-parts.tsx";

const CATEGORY_LABEL: Record<FormQuestion["category"], string> = {
  standard: "Standard field",
  resume: "Resume",
  cover_letter: "Cover letter",
  eeo: "Equal opportunity",
  attestation: "Attestation",
  authorization: "Work authorization",
  custom: "Custom question",
};

const REVIEWABLE = ["ready_for_review", "needs_attention"] as const;

/**
 * Questions the pipeline could not answer safely (docs/pipeline.md#4-tailor). You answer each
 * once; the API adds it to `answers.yaml` and every waiting application picks it up.
 */
export function QuestionsPage() {
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const status: OpenQuestionStatus = params.get("status") === "answered" ? "answered" : "open";
  const questions = useQuery({
    queryKey: ["questions", status],
    queryFn: () => api.listQuestions(status),
  });
  // Names for the waiting applications, which the question itself only knows by id.
  const lists = useQueries({
    queries: REVIEWABLE.map((s) => ({
      queryKey: ["applications", s],
      queryFn: () => api.listApplications({ status: s, limit: 100 }),
    })),
  });
  const jobNames = new Map(
    lists
      .flatMap((list) => list.data?.items ?? [])
      .flatMap(({ job }) =>
        job === null ? [] : [[job.id, `${job.title} at ${job.companyName}`] as const],
      ),
  );
  return (
    <>
      <PageHeader
        title="Questions"
        description="Form questions only you can answer. You answer each one once."
      >
        <label className="text-sm sm:w-48">
          <span className="label">Show</span>
          <select
            className="field w-full"
            value={status}
            onChange={(event) => {
              setParams(event.target.value === "answered" ? { status: "answered" } : {});
            }}
          >
            <option value="open">Open</option>
            <option value="answered">Answered</option>
          </select>
        </label>
      </PageHeader>
      {questions.isPending && <Loading />}
      {questions.isError && (
        <ErrorMessage error={questions.error} prefix="Could not load the questions" />
      )}
      {questions.isSuccess && questions.data.items.length === 0 && (
        <EmptyNote title={status === "open" ? "No open questions" : "Nothing answered yet"}>
          {status === "open"
            ? "When a form asks something only you can answer, it appears here."
            : undefined}
        </EmptyNote>
      )}
      <div className="space-y-4">
        {questions.data?.items.map((question) => (
          <QuestionCard key={question.id} question={question} jobNames={jobNames} />
        ))}
      </div>
    </>
  );
}

function QuestionCard({
  question,
  jobNames,
}: {
  question: OpenQuestion;
  jobNames: ReadonlyMap<string, string>;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const id = useId();
  const [value, setValue] = useState<AnswerValue>(null);
  const answer = useMutation({
    mutationFn: (text: string) => api.answerQuestion(question.id, { answer: text }),
    // The open list is not refetched here: the card stays to show what happened (the question
    // is refetched the next time the page mounts or the filter changes).
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["applications"] }),
        queryClient.invalidateQueries({ queryKey: ["application"] }),
      ]),
  });
  const asForm: FormQuestion = {
    key: question.id,
    label: question.label,
    description: question.description,
    required: question.required,
    kind: question.kind,
    options: question.options,
    category: question.category,
    maxLength: null,
  };
  const text = typeof value === "string" ? value : Array.isArray(value) ? value.join(", ") : "";

  return (
    <Section
      title={question.label}
      actions={
        <span className="flex gap-1.5">
          <Badge tone="neutral">{CATEGORY_LABEL[question.category]}</Badge>
          {question.required && <Badge tone="neutral">Required</Badge>}
        </span>
      }
    >
      {question.description !== null && (
        <SafeHtml html={question.description} className="prose-job mb-3 text-sm" />
      )}
      <p className="mb-3 text-sm text-ink-muted">
        {question.status === "answered" ? "Asked by " : "Waiting on this: "}
        {question.jobIds.map((jobId, index) => (
          <span key={jobId}>
            {index > 0 && ", "}
            <Link to={`/review/${encodeURIComponent(jobId)}`} className="link">
              {jobNames.get(jobId) ?? jobId}
            </Link>
          </span>
        ))}
      </p>
      {question.status === "answered" ? (
        <p className="text-sm text-success">
          Answered {question.answeredAt === null ? "" : formatDateTime(question.answeredAt)} · saved
          as <code>{question.answerId}</code>
        </p>
      ) : answer.isSuccess ? (
        <p className="text-sm text-success" role="status">
          Added to the answer bank as <code>{answer.data.answer.id}</code>;{" "}
          {answer.data.reansweredJobIds.length} waiting application
          {answer.data.reansweredJobIds.length === 1 ? "" : "s"} updated. Run{" "}
          <code>ja config pull</code> to bring it to your local file.
        </p>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim() !== "") answer.mutate(text.trim());
          }}
        >
          <label htmlFor={id} id={`${id}-label`} className="label">
            Your answer (used for this question on every form from now on)
          </label>
          <AnswerInput id={id} question={asForm} value={value} onChange={setValue} />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={answer.isPending || text.trim() === ""}
          >
            Save answer
          </button>
          {answer.isError && <ErrorMessage error={answer.error} prefix="Could not save" />}
        </form>
      )}
    </Section>
  );
}
