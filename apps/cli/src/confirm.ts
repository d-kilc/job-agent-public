import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";

/**
 * Asks a yes/no question on the terminal. Without a TTY (CI, a pipe) the answer is "no", so a
 * script can never spend money by accident; it has to pass `--yes`.
 */
export async function confirm(question: string): Promise<boolean> {
  if (!stdin.isTTY) return false;
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await rl.question(`${question} [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}
