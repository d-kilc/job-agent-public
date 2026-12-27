import type { DocumentRevision, FillPlan, FillPlanItem, FormQuestion } from "@job-agent/core";

/**
 * The reviewed answers as browser actions (docs/runner.md#the-application-packet). Pure: the
 * runner executes exactly this and nothing else (safety rule 2). Unanswered questions (`open`,
 * `blank`, a null value) are left out, so the adapter never types an empty string into a field
 * it doesn't know; a required one the form still has is caught by the snapshot comparison.
 */
export function buildFillPlan(
  revision: Pick<DocumentRevision, "answers">,
  questions: readonly FormQuestion[],
): FillPlan {
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const plan: FillPlanItem[] = [];
  for (const answer of revision.answers) {
    if (answer.value === null || answer.source === "open" || answer.source === "blank") continue;
    const question = byKey.get(answer.key);
    const kind = question?.kind ?? "text";
    const isDocument =
      answer.source === "document" &&
      (answer.value === "resume" || answer.value === "cover_letter");
    if (kind === "file" && !isDocument) continue;
    plan.push({
      fieldKey: answer.key,
      label: question?.label ?? answer.key,
      kind,
      required: question?.required ?? false,
      value: answer.value,
      document: isDocument && kind === "file" ? (answer.value as "resume" | "cover_letter") : null,
    });
  }
  return plan;
}
