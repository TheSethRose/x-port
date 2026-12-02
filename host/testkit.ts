// Test-only cleanup helpers. Windows keeps a file locked while any handle is open, so a temp
// folder is only removable after every server and every detached sync child has let go of the
// database inside it. Unix never complains, which is why this only shows up there.
import { existsSync, renameSync, rmSync } from "node:fs";

// Every host a test starts inherits this, so no test asks GitHub for the latest release.
process.env.XPORT_UPDATE_CHECK = "off";

/** True once nothing else holds the database file open. A rename is refused while it is. */
function unlocked(path: string): boolean {
  if (!existsSync(path)) return true;
  const probe = `${path}.probe`;
  try {
    renameSync(path, probe);
    renameSync(probe, path);
    return true;
  } catch {
    try { if (existsSync(probe)) renameSync(probe, path); } catch { /* leave it for the retry */ }
    return false;
  }
}

/** Waits on Windows only: Unix deletes a file another process still has open. */
async function settle(dbPath: string, ms: number): Promise<void> {
  if (process.platform !== "win32") return;
  const end = Date.now() + ms;
  let quietSince = 0;
  while (Date.now() < end) {
    if (unlocked(dbPath)) {
      // A detached sync child opens the database a moment after its command has exited, so wait
      // for a short quiet spell before deleting the folder it is about to use.
      quietSince ||= Date.now();
      if (Date.now() - quietSince >= 100) return;
    } else {
      quietSince = 0;
    }
    await Bun.sleep(25);
  }
}

/**
 * Removes a temp folder. Waits for a detached sync child first, retries the delete, and never
 * throws: cleanup must never be the reason a test fails.
 */
export async function removeTemp(dir: string, dbPath?: string, ms = 3000): Promise<void> {
  if (dbPath) await settle(dbPath, ms);
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch { /* a child still holds a file; the OS reclaims the folder later */ }
}

/** Polls until `check` is true, for work a detached child finishes after the command returned. */
export async function waitFor(check: () => boolean, ms = 10_000, step = 25): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await Bun.sleep(step);
  }
  return check();
}
