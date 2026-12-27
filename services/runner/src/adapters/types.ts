import type { DiscoveryAts, FillPlan, FormQuestions, QuestionKind } from "@job-agent/core";
import type { Page } from "playwright-core";

/** One field as the live form shows it (docs/runner.md#adapter-interface). */
export interface SnapshotField {
  /** The stable key: the input's `name` (Greenhouse: the API question's field name). */
  key: string;
  label: string;
  kind: QuestionKind;
  required: boolean;
  /** Rendered option labels for choice fields; empty when the field has none or they were not read. */
  options: string[];
  /**
   * A field the adapter fills from another field's value (Greenhouse's phone country picker from
   * the phone's dial code): required on the page but never in the reviewed questions.
   */
  derived: boolean;
}

export interface FormSnapshot {
  url: string;
  fields: SnapshotField[];
}

/** Where the downloaded documents are. */
export interface LocalFiles {
  resume: string | null;
  coverLetter: string | null;
}

export interface FillFailure {
  key: string;
  /** What went wrong, in words that carry no field value. */
  reason: string;
}

export interface FillReport {
  filled: string[];
  failed: FillFailure[];
}

export type SubmitOutcome =
  /** The URL or text that proved it. */
  | { kind: "confirmed"; evidence: string }
  | { kind: "validation_errors"; fields: string[] }
  /** A captcha or interactive check is visible. */
  | { kind: "challenge" }
  /** The form asks for an emailed code. */
  | { kind: "verification_code" }
  /** Nothing recognisable happened (yet). */
  | { kind: "unknown"; url: string };

export type OpenResult = "form" | "closed";

/**
 * Translates the fill plan into browser actions and reports what it saw. No business decisions:
 * those are in run.ts (docs/runner.md#run-sequence).
 */
export interface ApplyAdapter {
  readonly ats: DiscoveryAts;
  /** Hosts whose POST requests the dry-run block aborts (suffix match). */
  readonly submissionHosts: readonly string[];
  canHandle(url: string): boolean;
  /** Navigate to the hosted form (from an embed URL if needed) and wait for it, or find the posting gone. */
  open(page: Page, applyUrl: string): Promise<OpenResult>;
  /** Read the live form: fields, labels, types, options, required flags. */
  inspect(page: Page): Promise<FormSnapshot>;
  /** Fill every field in the plan and read each value back. Never submits. */
  fill(
    page: Page,
    plan: FillPlan,
    files: LocalFiles,
    questions: FormQuestions | null,
  ): Promise<FillReport>;
  /** Click submit, then classify what happened. */
  submit(page: Page): Promise<SubmitOutcome>;
  /** Classify the page as it is now, without clicking (used while waiting for a human). */
  observe(page: Page): Promise<SubmitOutcome>;
  /**
   * Type an emailed security code into the visible code field and submit it again, then classify
   * what happened (M8). Only called after `submit` or `observe` reported `verification_code`.
   */
  enterCode(page: Page, code: string): Promise<SubmitOutcome>;
}
