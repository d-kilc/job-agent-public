/**
 * Wraps a command body so an expected failure (bad config, no credentials, budget, cancelled
 * prompt) prints its message and exits 1 instead of dumping a stack trace.
 */
export async function withErrors(body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
