import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function stale(dir: string, maxHoldMs: number): boolean {
  try {
    const age = Date.now() - statSync(dir).mtimeMs;
    let owner: { pid?: number } = {};
    try {
      owner = JSON.parse(readFileSync(join(dir, "owner.json"), "utf8")) as { pid?: number };
    } catch {
      return age > 5000;
    }
    return age > maxHoldMs || owner.pid === undefined || !alive(owner.pid);
  } catch {
    return false;
  }
}

/**
 * One open question at a time across every araxia process on this machine. The lock is a folder, which
 * can be created by only one process; a lock whose owner is gone or has held it too long is taken over.
 * Waiting uses a monotonic clock, so a clock change cannot shorten or lengthen it.
 */
export async function withAskLock<T>(home: string, waitMs: number, maxHoldMs: number, body: () => Promise<T>): Promise<T | "busy"> {
  const dir = join(home, "ask.lock");
  const started = performance.now();
  for (;;) {
    try {
      mkdirSync(dir, { mode: 0o700 });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (stale(dir, maxHoldMs)) {
        try {
          const aside = `${dir}.stale.${randomBytes(4).toString("hex")}`;
          renameSync(dir, aside);
          rmSync(aside, { recursive: true, force: true });
        } catch {
          /* another process took it over first */
        }
        continue;
      }
      if (performance.now() - started > waitMs) return "busy";
      await sleep(150);
    }
  }
  writeFileSync(join(dir, "owner.json"), JSON.stringify({ pid: process.pid }));
  try {
    return await body();
  } finally {
    // Renaming is one step, so nobody sees a half-removed lock and mistakes it for an abandoned one.
    const gone = `${dir}.released.${randomBytes(4).toString("hex")}`;
    try {
      renameSync(dir, gone);
      rmSync(gone, { recursive: true, force: true });
    } catch {
      /* it was already taken over */
    }
  }
}
