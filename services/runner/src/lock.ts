import { open, readFile, rm } from "node:fs/promises";

/**
 * One `ja-runner run` at a time (launchd and a manual run share the Chrome profile). The lock is
 * a file holding the pid; a lock left by a process that is gone is taken over.
 */
export async function acquireRunLock(
  path: string,
  isAlive: (pid: number) => boolean = processIsAlive,
): Promise<(() => Promise<void>) | null> {
  for (let tries = 0; tries < 2; tries += 1) {
    try {
      const handle = await open(path, "wx");
      await handle.writeFile(String(process.pid));
      await handle.close();
      return () => rm(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const pid = Number.parseInt(await readFile(path, "utf8").catch(() => ""), 10);
      if (Number.isInteger(pid) && pid > 0 && isAlive(pid)) return null;
      await rm(path, { force: true });
    }
  }
  return null;
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
