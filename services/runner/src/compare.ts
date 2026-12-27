import type { FillPlan, FormQuestions } from "@job-agent/core";
import type { FormSnapshot } from "./adapters/types.ts";

export type CompareResult =
  | { ok: true }
  | {
      ok: false;
      /** Field keys involved, for the attempt record. */
      fieldKeys: string[];
      /** Why, in words without values (one line per problem). */
      reasons: string[];
    };

/**
 * Safety rule 2 (docs/runner.md#safety-rules): the live form must still be the one that was
 * reviewed. Every required live field must be in the plan, every planned field must still exist
 * with the same kind, and every planned choice must still be offered. Anything else is
 * `form_changed`: the runner never improvises an answer at submit time.
 */
export function compareForm(
  snapshot: FormSnapshot,
  expected: FormQuestions | null,
  plan: FillPlan,
): CompareResult {
  const reasons: string[] = [];
  const keys = new Set<string>();
  const planned = new Map(plan.map((item) => [item.fieldKey, item]));
  const live = new Map(snapshot.fields.map((field) => [field.key, field]));
  const expectedByKey = new Map((expected?.questions ?? []).map((q) => [q.key, q]));

  for (const field of snapshot.fields) {
    if (field.derived || !field.required || planned.has(field.key)) continue;
    reasons.push(`required field ${field.key} is not in the plan`);
    keys.add(field.key);
  }

  for (const item of plan) {
    const field = live.get(item.fieldKey);
    if (field === undefined) {
      reasons.push(`planned field ${item.fieldKey} is not on the form`);
      keys.add(item.fieldKey);
      continue;
    }
    if (!sameKind(item.kind, field.kind)) {
      reasons.push(`field ${item.fieldKey} is now a ${field.kind}, the plan has a ${item.kind}`);
      keys.add(item.fieldKey);
      continue;
    }
    if ((item.kind === "select" || item.kind === "multiselect") && field.options.length > 0) {
      const values = Array.isArray(item.value)
        ? item.value
        : item.value === null
          ? []
          : [item.value];
      const question = expectedByKey.get(item.fieldKey);
      const offered = new Set(field.options.map(normalize));
      for (const value of values) {
        const label = question?.options.find((o) => o.value === value)?.label ?? value;
        if (!offered.has(normalize(label))) {
          reasons.push(`field ${item.fieldKey} no longer offers the planned option`);
          keys.add(item.fieldKey);
          break;
        }
      }
    }
  }

  return reasons.length === 0 ? { ok: true } : { ok: false, fieldKeys: [...keys], reasons };
}

/** `text` and `textarea` are interchangeable inputs; everything else must match exactly. */
function sameKind(planned: string, live: string): boolean {
  const text = new Set(["text", "textarea"]);
  if (text.has(planned) && text.has(live)) return true;
  return planned === live;
}

function normalize(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}
