# @job-agent/core

Domain contracts shared by every package and the web app: zod schemas (`Job`, `Company`, `Application`, `Profile`, `SearchPreferences`, `AnswerBank`), ids, the application state machine (`transition()`, the only way to change status), and YAML config parsing.

Runtime-agnostic: no Node built-ins in `src` (enforced by ESLint). See [docs/data-model.md](../../docs/data-model.md).
