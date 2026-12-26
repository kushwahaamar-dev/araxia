import { randomBytes as nodeRandom } from "node:crypto";
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseJson, toB64u, type PinnedKey } from "@araxia/core";

export interface PinnedEntry {
  key: PinnedKey;
  /** Where the key lives: this laptop's page or a phone through the mailbox. */
  via: "local" | "phone";
  rpId: string;
  origin: string;
  addedAt: string;
}

export interface Config {
  version: 2;
  /** Identifies this machine in every action it asks for. */
  executor: string;
  keys: PinnedEntry[];
  /** Rules for commands that need approval. See guard.ts. */
  guard: string[];
  presence: "off" | "required";
  /** Port of the localhost approval page. */
  port: number;
  /** Where the phone page and mailbox live, for example https://araxia.example. Null until a phone is paired. */
  site: string | null;
  mailbox: { secret: string; next: number } | null;
}

export const DEFAULT_PORT = 42030;

/** How to start this very program again, for messages: it may have come from npx, so `araxia` need not be on PATH. */
export function invocation(): string {
  const file = process.argv[1];
  return file ? `node ${file}` : "araxia";
}

export const DEFAULT_GUARD = [
  "vercel deploy --prod",
  "vercel --prod",
  "npm publish",
  "pnpm publish",
  "yarn publish",
  "git push --force",
  "git push -f",
  "git push --delete",
  "gh release create",
  "gh repo delete",
  "terraform apply",
  "terraform destroy",
  "kubectl delete",
  "docker push",
  "rm -rf",
];

export class StateError extends Error {}

export function stateDir(): string {
  return process.env.ARAXIA_HOME ?? join(process.env.HOME ?? homedir(), ".araxia");
}

/** The folder and everything in it belongs to this user and nobody else can write to it. */
export function ensureState(dir = stateDir()): string {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = statSync(dir);
  if (!st.isDirectory()) throw new StateError(`${dir} is not a folder.`);
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) throw new StateError(`${dir} belongs to another user, so it is not safe to use.`);
  if ((st.mode & 0o077) !== 0) chmodSync(dir, 0o700);
  for (const sub of ["nonces", "tickets", "receipts"]) mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 });
  return dir;
}

const path = (name: string, dir = stateDir()): string => join(dir, name);

export function newExecutorId(): string {
  return toB64u(nodeRandom(16));
}

export function defaultConfig(): Config {
  return { version: 2, executor: newExecutorId(), keys: [], guard: [...DEFAULT_GUARD], presence: "off", port: DEFAULT_PORT, site: null, mailbox: null };
}

/** Writes through a temporary file and a rename, so a crash leaves the old file or the new one. */
export function writeFileAtomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.${toB64u(nodeRandom(6))}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}

export function loadConfig(dir = stateDir()): Config | null {
  const file = path("config.json", dir);
  if (!existsSync(file)) return null;
  const raw = parseJson(readFileSync(file, "utf8")) as unknown as Config;
  if ((raw.version as number) !== 2) throw new StateError("config.json is from a different version of araxia.");
  return raw;
}

export function requireConfig(dir = stateDir()): Config {
  const c = loadConfig(dir);
  if (!c) throw new StateError(`araxia is not set up on this machine. Run: ${invocation()} setup`);
  return c;
}

export function saveConfig(c: Config, dir = ensureState()): void {
  writeFileAtomic(path("config.json", dir), JSON.stringify(c, null, 2) + "\n");
}

/** Reads, changes and saves the config while holding a short file lock, so two processes cannot lose each other's change. */
export function updateConfig(change: (c: Config) => void, dir = ensureState()): Config {
  return withFileLock(path("config.lock", dir), () => {
    const c = requireConfig(dir);
    change(c);
    saveConfig(c, dir);
    return c;
  });
}

export function withFileLock<T>(lockFile: string, body: () => T): T {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      closeSync(openSync(lockFile, "wx", 0o600));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const held = statSync(lockFile, { throwIfNoEntry: false });
      if (held === undefined) continue; // released between the two calls
      if (Date.now() - held.mtimeMs > 10_000) {
        try {
          const aside = `${lockFile}.stale.${process.pid}`;
          // another waiter may have replaced the abandoned lock with its own by now
          if (statSync(lockFile).ino === held.ino) {
            renameSync(lockFile, aside);
            rmSync(aside, { force: true });
          }
        } catch {
          /* someone else removed it first */
        }
      } else if (Date.now() > deadline) throw new StateError("another araxia process is holding the config lock.");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return body();
  } finally {
    rmSync(lockFile, { force: true });
  }
}

export interface Secrets {
  [name: string]: string;
}

export function loadSecrets(dir = stateDir()): Secrets {
  const file = path("secrets.json", dir);
  return existsSync(file) ? (parseJson(readFileSync(file, "utf8")) as unknown as Secrets) : {};
}

export function saveSecret(name: string, value: string, dir = ensureState()): void {
  withFileLock(path("secrets.lock", dir), () => {
    const all = loadSecrets(dir);
    all[name] = value;
    writeFileAtomic(path("secrets.json", dir), JSON.stringify(all, null, 2) + "\n");
  });
}

/**
 * Claims a nonce by creating its file exclusively. The first process to ask gets true; every later one,
 * in any process, gets false. A claim is never released, so a crash after claiming spends the approval.
 */
export function claimNonce(nonce: string, dir = ensureState()): boolean {
  if (!/^[A-Za-z0-9_-]{43}$/.test(nonce)) throw new StateError("the nonce is not in the expected form");
  try {
    const fd = openSync(join(dir, "nonces", nonce), "wx", 0o600);
    writeSync(fd, JSON.stringify({ claimedAt: new Date().toISOString(), pid: process.pid }) + "\n");
    closeSync(fd);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}

export interface LogEntry {
  at: string;
  event: "asked" | "approved" | "refused" | "paused" | "ran" | "finished" | "blocked" | "enrolled" | "forgot";
  kind?: string;
  summary?: string;
  nonce?: string;
  detail?: string;
}

export function appendLog(entry: Omit<LogEntry, "at">, dir = ensureState()): void {
  appendFileSync(path("log.jsonl", dir), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n", { mode: 0o600 });
}

export function readLog(dir = stateDir()): LogEntry[] {
  const file = path("log.jsonl", dir);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => parseJson(l) as unknown as LogEntry);
}

/** Nonces that were claimed but have no "finished" log line: the process died or is still running. */
export function unfinishedClaims(dir = stateDir()): string[] {
  const finished = new Set(readLog(dir).filter((e) => e.event === "finished" || e.event === "blocked").map((e) => e.nonce));
  const dirName = join(dir, "nonces");
  return existsSync(dirName) ? readdirSync(dirName).filter((n) => !finished.has(n)) : [];
}

export function ticketFile(nonce: string, dir = stateDir()): string {
  if (!/^[A-Za-z0-9_-]{43}$/.test(nonce)) throw new StateError("a ticket name is a 43 character nonce");
  return join(dir, "tickets", `${nonce}.json`);
}

export interface Refusals {
  count: number;
  pausedUntil: number;
}

export function loadRefusals(dir = stateDir()): Refusals {
  const file = path("refusals.json", dir);
  return existsSync(file) ? (parseJson(readFileSync(file, "utf8")) as unknown as Refusals) : { count: 0, pausedUntil: 0 };
}

export function saveRefusals(r: Refusals, dir = ensureState()): void {
  writeFileAtomic(path("refusals.json", dir), JSON.stringify(r) + "\n");
}
