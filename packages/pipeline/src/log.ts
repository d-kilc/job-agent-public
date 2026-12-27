/**
 * What a stage logs through. Powertools' logger and `console` both fit. Stages log ids, statuses
 * and counts, never posting text, profile content or prompts (docs/security.md).
 */
export interface StageLogger {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

export const silentLogger: StageLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** A logger that keeps every line, for tests. */
export function recordingLogger(): StageLogger & {
  lines: { level: "info" | "warn" | "error"; message: string; data?: Record<string, unknown> }[];
} {
  const lines: ReturnType<typeof recordingLogger>["lines"] = [];
  return {
    lines,
    info: (message, data) => {
      lines.push({ level: "info", message, data });
    },
    warn: (message, data) => {
      lines.push({ level: "warn", message, data });
    },
    error: (message, data) => {
      lines.push({ level: "error", message, data });
    },
  };
}
