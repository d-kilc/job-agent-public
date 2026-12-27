import {
  ConfigFileKind,
  Seniority,
  type Flags,
  type PreferencesResponse,
  type SearchPreferences,
  type Settings,
} from "@job-agent/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";
import { ApiRequestError } from "../api/client.ts";
import { useApi } from "../api/context.ts";
import { formatDateTime } from "../components/format.ts";
import { ErrorMessage, Loading, PageHeader, Section } from "../components/ui.tsx";
import { REMOTE_OPTIONS, fromDraft, toDraft, type Draft } from "./preferences-draft.ts";

export function SettingsPage() {
  const api = useApi();
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api.getSettings() });
  const preferences = useQuery({
    queryKey: ["preferences"],
    queryFn: () => api.getPreferences(),
  });

  return (
    <>
      <PageHeader
        title="Settings"
        description="Switches, status and what the pipeline looks for."
      />
      <div className="grid gap-4 lg:grid-cols-2">
        {settings.isPending && <Loading />}
        {settings.isError && (
          <ErrorMessage error={settings.error} prefix="Could not load settings" />
        )}
        {settings.isSuccess && (
          <>
            <FlagsSection flags={settings.data.flags} />
            <StatusSection settings={settings.data} />
          </>
        )}
      </div>
      <div className="mt-4">
        {preferences.isPending && <Loading label="Loading preferences…" />}
        {preferences.isError && (
          <ErrorMessage error={preferences.error} prefix="Could not load search preferences" />
        )}
        {preferences.isSuccess && <PreferencesForm current={preferences.data} />}
      </div>
    </>
  );
}

function FlagsSection({ flags }: { flags: Flags }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const patch = useMutation({
    mutationFn: (change: Partial<Pick<Flags, "pipelineEnabled" | "submissionsEnabled">>) =>
      api.patchFlags(change),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["settings"] }),
  });
  return (
    <Section title="Switches">
      <p className="mb-3 text-sm text-ink-muted">
        Both are enforced server-side: the pipeline and the runner read them before every step.
      </p>
      <Toggle
        id="flag-pipeline"
        label="Pipeline enabled"
        hint="Off pauses discovery, scoring and tailoring."
        checked={flags.pipelineEnabled}
        disabled={patch.isPending}
        onChange={(pipelineEnabled) => {
          patch.mutate({ pipelineEnabled });
        }}
      />
      <Toggle
        id="flag-submissions"
        label="Submissions enabled"
        hint="The kill switch: off means nothing is submitted, even if approved."
        checked={flags.submissionsEnabled}
        disabled={patch.isPending}
        onChange={(submissionsEnabled) => {
          patch.mutate({ submissionsEnabled });
        }}
      />
      {flags.updatedAt !== null && (
        <p className="mt-2 text-xs text-ink-muted">Changed {formatDateTime(flags.updatedAt)}</p>
      )}
      {patch.isError && (
        <div className="mt-2">
          <ErrorMessage error={patch.error} prefix="Could not change the switch" />
        </div>
      )}
    </Section>
  );
}

function Toggle({
  id,
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-line py-3 last:border-b-0">
      <label htmlFor={id} className="min-w-0 text-sm">
        <span className="font-medium text-ink">{label}</span>
        <span className="mt-0.5 block text-ink-muted">{hint}</span>
      </label>
      <span className="relative inline-flex shrink-0 items-center">
        <input
          id={id}
          type="checkbox"
          role="switch"
          className="peer absolute inset-0 z-10 cursor-pointer opacity-0 disabled:cursor-not-allowed"
          checked={checked}
          disabled={disabled}
          onChange={(event) => {
            onChange(event.target.checked);
          }}
        />
        <span
          aria-hidden="true"
          className="h-6 w-11 rounded-full bg-line-strong transition-colors peer-checked:bg-accent peer-disabled:opacity-50 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-0.5 size-5 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-5"
        />
      </span>
    </div>
  );
}

function StatusSection({ settings }: { settings: Settings }) {
  const { spend, autonomy, submissionsToday, runner, config, discovery } = settings;
  return (
    <Section title="Status">
      <dl className="grid gap-x-6 gap-y-0.5 text-sm sm:grid-cols-[max-content_1fr] sm:gap-y-2 [&>dd]:mb-2 [&>dd]:text-ink sm:[&>dd]:mb-0">
        <dt className="text-ink-muted">LLM spend today</dt>
        <dd>
          ${spend.costUsd.toFixed(2)} of ${spend.budgetUsd.toFixed(2)} (
          {Math.round(spend.usedPercent)}
          %, {spend.calls} calls)
        </dd>
        <dt className="text-ink-muted">Autonomy</dt>
        <dd>
          {autonomy.mode === "review_all" ? "Review everything" : "Auto-submit"} · min score{" "}
          {autonomy.autoSubmitMinScore} · {autonomy.dailySubmissionCap}/day ·{" "}
          {autonomy.perCompanyCapPer30Days} per company per 30 days
        </dd>
        <dt className="text-ink-muted">Submissions today</dt>
        <dd>{submissionsToday}</dd>
        <dt className="text-ink-muted">Runner heartbeat</dt>
        <dd>
          {runner.lastHeartbeatAt === null ? "none yet" : formatDateTime(runner.lastHeartbeatAt)}
          {runner.runnerVersion !== null ? ` · ja-runner ${runner.runnerVersion}` : ""}
          {runner.lastClaimAt !== null ? ` · last claim ${formatDateTime(runner.lastClaimAt)}` : ""}
        </dd>
        <dt className="text-ink-muted">Last discovery</dt>
        <dd>
          {discovery === null
            ? "none yet"
            : `${formatDateTime(discovery.finishedAt)} · ${String(discovery.totalJobs)} jobs, ${String(discovery.newCount)} new, ${String(discovery.closedCount)} closed, ${String(discovery.failedCompanies)} boards failed`}
        </dd>
        {ConfigFileKind.options.map((kind) => (
          <Config key={kind} kind={kind} etag={config[kind]?.etag ?? null} />
        ))}
      </dl>
    </Section>
  );
}

function Config({ kind, etag }: { kind: ConfigFileKind; etag: string | null }) {
  return (
    <>
      <dt className="text-ink-muted">{kind}</dt>
      <dd className="truncate font-mono text-xs" title={etag ?? undefined}>
        {etag ?? "not pushed"}
      </dd>
    </>
  );
}

// ---- Search preferences -------------------------------------------------------------------

function PreferencesForm({ current }: { current: PreferencesResponse }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>(() => toDraft(current.preferences));
  const [issues, setIssues] = useState<string[]>([]);
  const save = useMutation({
    mutationFn: (preferences: SearchPreferences) =>
      api.putPreferences({ preferences, etag: current.etag }),
    onSuccess: (response) => {
      queryClient.setQueryData(["preferences"], response);
      return queryClient.invalidateQueries({ queryKey: ["settings"] });
    },
  });
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
  };
  const text = (key: keyof Draft, label: string, hint?: string, rows = 3) => (
    <Field label={label} hint={hint}>
      {(id) => (
        <textarea
          id={id}
          className="field w-full"
          rows={rows}
          value={String(draft[key])}
          onChange={(event) => {
            set(key, event.target.value as Draft[typeof key]);
          }}
        />
      )}
    </Field>
  );
  const number = (key: keyof Draft, label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      {(id) => (
        <input
          id={id}
          className="field w-full"
          inputMode="decimal"
          value={String(draft[key])}
          onChange={(event) => {
            set(key, event.target.value as Draft[typeof key]);
          }}
        />
      )}
    </Field>
  );

  const conflict = save.error instanceof ApiRequestError && save.error.status === 409;

  return (
    <Section title="Search preferences">
      <p className="mb-4 text-sm text-ink-muted">
        What to look for and how autonomous to be. Saving writes{" "}
        <code>config/preferences.yaml</code> in the bucket; run <code>ja config pull</code> to bring
        it to your machine. One entry per line in the multi-line fields.
      </p>
      <form
        className="grid gap-4 md:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = fromDraft(draft);
          if (!parsed.success) {
            setIssues(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
            return;
          }
          setIssues([]);
          save.mutate(parsed.data);
        }}
      >
        {text("titles", "Title phrases", "A posting is relevant when its title contains one.")}
        {text("excludeTitleKeywords", "Exclude title words")}
        <Fieldset legend="Seniority" hint="Leave all unchecked to accept any.">
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {Seniority.options.map((level) => (
              <label key={level} className="flex min-h-8 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={draft.seniority.includes(level)}
                  onChange={(event) => {
                    set(
                      "seniority",
                      event.target.checked
                        ? [...draft.seniority, level]
                        : draft.seniority.filter((s) => s !== level),
                    );
                  }}
                />
                {level}
              </label>
            ))}
          </div>
        </Fieldset>
        <Field label="Remote">
          {(id) => (
            <select
              id={id}
              className="field w-full"
              value={draft.remote}
              onChange={(event) => {
                set("remote", event.target.value as Draft["remote"]);
              }}
            >
              {REMOTE_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          )}
        </Field>
        {text(
          "remoteRegions",
          "Remote regions",
          "Regions a remote role must allow; empty means any.",
          2,
        )}
        {text("cities", "Cities", "On-site or hybrid locations you accept.", 2)}
        {number("minBaseSalary", "Minimum base salary", "Empty means no floor.")}
        <Field label="Currency">
          {(id) => (
            <input
              id={id}
              className="field w-full"
              maxLength={3}
              value={draft.currency}
              onChange={(event) => {
                set("currency", event.target.value);
              }}
            />
          )}
        </Field>
        {text(
          "authorizedCountries",
          "Authorized countries",
          "Where you may work without sponsorship.",
          2,
        )}
        <Fieldset legend="Sponsorship">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.requiresSponsorship}
              onChange={(event) => {
                set("requiresSponsorship", event.target.checked);
              }}
            />
            I require visa sponsorship
          </label>
        </Fieldset>
        {number(
          "minScoreToTailor",
          "Minimum score to tailor",
          "Jobs below this stop at below threshold.",
        )}
        {text(
          "guidance",
          "Scoring guidance",
          "Soft preferences in your words; weighed, never filtered on.",
          4,
        )}
        {number(
          "dailyLlmBudgetUsd",
          "Daily LLM budget (USD)",
          "A hard cap, checked before every call.",
        )}
        <Field label="Autonomy mode">
          {(id) => (
            <select
              id={id}
              className="field w-full"
              value={draft.mode}
              onChange={(event) => {
                set("mode", event.target.value as Draft["mode"]);
              }}
            >
              <option value="review_all">Review every application</option>
              <option value="auto_submit">Auto-submit above the score below</option>
            </select>
          )}
        </Field>
        {number("autoSubmitMinScore", "Auto-submit minimum score")}
        {number("dailySubmissionCap", "Daily submission cap")}
        {number("perCompanyCapPer30Days", "Per-company cap per 30 days")}
        <div className="md:col-span-2">
          {issues.length > 0 && (
            <ul role="alert" className="mb-3 list-disc pl-5 text-sm text-danger">
              {issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
          {save.isError && (
            <div className="mb-3">
              <ErrorMessage
                error={
                  conflict
                    ? new Error(
                        "The preferences changed elsewhere since you loaded them. Reload and try again.",
                      )
                    : save.error
                }
                prefix="Could not save"
              />
            </div>
          )}
          {save.isSuccess && (
            <p className="mb-3 text-sm text-success" role="status">
              Saved.
            </p>
          )}
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            Save preferences
          </button>
        </div>
      </form>
    </Section>
  );
}

/** A labelled control; the hint sits outside the label so the label text stays exact. */
function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="text-sm">
      <label htmlFor={id} className="label">
        {label}
      </label>
      {children(id)}
      {hint !== undefined && <p className="mt-1 text-xs text-ink-muted">{hint}</p>}
    </div>
  );
}

/** For a group of controls that have labels of their own (nested labels are invalid HTML). */
function Fieldset({
  legend,
  hint,
  children,
}: {
  legend: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <fieldset className="text-sm">
      <legend className="label">{legend}</legend>
      {children}
      {hint !== undefined && <span className="mt-1 block text-xs text-ink-muted">{hint}</span>}
    </fieldset>
  );
}
