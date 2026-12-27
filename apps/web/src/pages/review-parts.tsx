import type {
  AnswerSource,
  AnswerValue,
  FidelitySummary,
  FormQuestion,
  ProfileSource,
  SourcedText,
  TailoredResume,
} from "@job-agent/core";
import { Badge, type Tone } from "../components/ui.tsx";

/** Where an answer or a line came from, as a badge (docs/frontend-and-api.md#principles). */
const SOURCE_TONE: Record<AnswerSource, Tone> = {
  profile: "neutral",
  document: "neutral",
  eeo: "neutral",
  bank: "neutral",
  llm: "info",
  user: "neutral",
  open: "warning",
  blank: "neutral",
};

const SOURCE_LABEL: Record<AnswerSource, string> = {
  profile: "From your profile",
  document: "Attached file",
  eeo: "EEO settings",
  bank: "Answer bank",
  llm: "AI draft",
  user: "Your edit",
  open: "Needs your answer",
  blank: "Left blank",
};

export function SourceBadge({ source }: { source: AnswerSource }) {
  return <Badge tone={SOURCE_TONE[source]}>{SOURCE_LABEL[source]}</Badge>;
}

/** A generated line with its profile sources on hover and as small ids underneath. */
export function SourcedLine({
  line,
  sources,
  as = "li",
}: {
  line: SourcedText;
  sources: Map<string, ProfileSource>;
  as?: "li" | "p";
}) {
  const cited = line.sourceIds.map((id) => ({ id, source: sources.get(id) }));
  const title = cited
    .map(({ id, source }) =>
      source === undefined ? `${id}: (not in the profile)` : `${id}: ${source.text}`,
    )
    .join("\n");
  const body = (
    <>
      <span title={title === "" ? undefined : title}>{line.text}</span>
      {cited.length > 0 && (
        <span className="ml-2 text-xs text-ink-faint">
          {cited.map(({ id, source }) => (
            <span key={id} className={source === undefined ? "text-danger" : undefined}>
              {id}{" "}
            </span>
          ))}
        </span>
      )}
    </>
  );
  return as === "li" ? <li>{body}</li> : <p>{body}</p>;
}

/** The tailored resume as structured lines (the PDF is beside it). */
export function ResumeLines({
  resume,
  sources,
}: {
  resume: TailoredResume;
  sources: Map<string, ProfileSource>;
}) {
  const heading = (id: string, fallback: string) => sources.get(id)?.text ?? `${fallback} (${id})`;
  return (
    <div className="space-y-4 text-sm">
      {resume.summary !== null && (
        <div>
          <h3 className="mb-1 font-medium">Summary</h3>
          <SourcedLine line={resume.summary} sources={sources} as="p" />
        </div>
      )}
      <div>
        <h3 className="mb-1 font-medium">Experience</h3>
        {resume.experience.map((role) => (
          <div key={role.experienceId} className="mb-2">
            <p className="text-ink-soft">{heading(role.experienceId, "unknown role")}</p>
            <ul className="list-disc space-y-0.5 pl-5">
              {role.bullets.map((bullet, index) => (
                <SourcedLine
                  key={`${role.experienceId}-${String(index)}`}
                  line={bullet}
                  sources={sources}
                />
              ))}
            </ul>
          </div>
        ))}
      </div>
      {resume.projects.length > 0 && (
        <div>
          <h3 className="mb-1 font-medium">Projects</h3>
          {resume.projects.map((project) => (
            <div key={project.projectId} className="mb-2">
              <p className="text-ink-soft">{heading(project.projectId, "unknown project")}</p>
              <ul className="list-disc space-y-0.5 pl-5">
                {project.bullets.map((bullet, index) => (
                  <SourcedLine
                    key={`${project.projectId}-${String(index)}`}
                    line={bullet}
                    sources={sources}
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      <div>
        <h3 className="mb-1 font-medium">Education</h3>
        <ul className="list-disc pl-5">
          {resume.educationIds.map((id) => (
            <li key={id}>{heading(id, "unknown education")}</li>
          ))}
        </ul>
      </div>
      <div>
        <h3 className="mb-1 font-medium">Skills</h3>
        {resume.skills.map((group) => (
          <p key={group.name}>
            <span className="text-ink-soft">{group.name}:</span> {group.skills.join(", ")}
          </p>
        ))}
      </div>
      {resume.requirementsAddressed.length > 0 && (
        <p className="text-ink-muted">Addresses: {resume.requirementsAddressed.join(" · ")}</p>
      )}
    </div>
  );
}

/** Whether the generated text passed the checks against your profile, as a badge. */
export function FidelityBadge({ fidelity }: { fidelity: FidelitySummary | null }) {
  if (fidelity === null) return <Badge tone="neutral">Not checked</Badge>;
  if (fidelity.passed) return <Badge tone="success">Matches your profile</Badge>;
  return <Badge tone="warning">Wording to check</Badge>;
}

/** An input for one answer, shaped by the question's kind and options. */
export function AnswerInput({
  question,
  value,
  onChange,
  id,
}: {
  question: FormQuestion;
  value: AnswerValue;
  onChange: (value: AnswerValue) => void;
  id: string;
}) {
  if (question.kind === "file") {
    return (
      <span className="text-sm text-ink-muted">
        {typeof value === "string" ? value : "(no file)"}
      </span>
    );
  }
  if (question.kind === "multiselect") {
    const selected = Array.isArray(value) ? value : value === null ? [] : [value];
    return (
      <div className="flex flex-wrap gap-3" role="group" aria-labelledby={`${id}-label`}>
        {question.options.map((option) => (
          <label key={option.value} className="flex items-center gap-1 text-sm">
            <input
              type="checkbox"
              checked={selected.includes(option.value)}
              onChange={(event) => {
                onChange(
                  event.target.checked
                    ? [...selected, option.value]
                    : selected.filter((v) => v !== option.value),
                );
              }}
            />
            {option.label}
          </label>
        ))}
      </div>
    );
  }
  if (question.options.length > 0) {
    return (
      <select
        id={id}
        className="field w-full"
        value={typeof value === "string" ? value : ""}
        onChange={(event) => {
          onChange(event.target.value === "" ? null : event.target.value);
        }}
      >
        <option value="">—</option>
        {question.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }
  const text = typeof value === "string" ? value : Array.isArray(value) ? value.join(", ") : "";
  if (question.kind === "textarea") {
    return (
      <textarea
        id={id}
        className="field w-full"
        rows={Math.min(8, Math.max(3, text.split("\n").length + 1))}
        value={text}
        maxLength={question.maxLength ?? undefined}
        onChange={(event) => {
          onChange(event.target.value === "" ? null : event.target.value);
        }}
      />
    );
  }
  return (
    <input
      id={id}
      className="field w-full"
      type={question.kind === "number" ? "number" : "text"}
      value={text}
      maxLength={question.maxLength ?? undefined}
      onChange={(event) => {
        onChange(event.target.value === "" ? null : event.target.value);
      }}
    />
  );
}
