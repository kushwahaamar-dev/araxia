import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { allowRecordedFromEnv, checkPresence, defaultSocketPath, type PresenceVerdict } from "../src/presence.js";

const root = resolve(import.meta.dirname, "../../..");
const python = process.env["ARAXIA_PYTHON"] ?? "python3";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function scratch(): string {
  // a Unix socket path has to stay short, so this is not under the repository
  const dir = mkdtempSync(join(tmpdir(), "ax"));
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** Starts the real Python bridge on a recording and waits until its socket exists. */
async function startBridge(recording: string, stopAt: number): Promise<string> {
  const home = scratch();
  const child: ChildProcess = spawn(
    python,
    ["-m", "bridge.main", "--replay", `capture/${recording}`, "--stop-at", String(stopAt)],
    { cwd: root, env: { ...process.env, ARAXIA_HOME: home }, stdio: ["ignore", "pipe", "pipe"] },
  );
  const exited = new Promise<void>((done) => child.once("exit", () => { done(); }));
  cleanups.push(async () => {
    child.kill("SIGTERM");
    await exited;
  });
  const path = join(home, "band.sock");
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null) throw new Error(`the bridge exited with ${String(child.exitCode)}`);
    const verdict = await checkPresence({ socketPath: path, allowRecorded: true });
    if (verdict.ok || !verdict.reason.startsWith("no band bridge")) return path;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("the bridge never opened its socket");
}

/** A stand-in bridge that sends whatever bytes it is given, to test how the client reads them. */
async function fakeBridge(reply: string | null, hang = false): Promise<string> {
  const dir = scratch();
  const path = join(dir, "band.sock");
  const server: Server = createServer((client) => {
    client.on("data", () => {
      if (hang) return;
      if (reply !== null) client.end(reply);
    });
    client.on("error", () => undefined);
  });
  await new Promise<void>((done) => server.listen(path, done));
  chmodSync(path, 0o600);
  cleanups.push(() => new Promise<void>((done) => server.close(() => { done(); })));
  return path;
}

/** The reason in a refusal; fails the test if the verdict was ok. */
function reasonOf(verdict: PresenceVerdict): string {
  if (verdict.ok) throw new Error("expected a refusal");
  return verdict.reason;
}

const answer = (extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ v: 1, source: "live", state: "READY", flat_ms: 2000, age_ms: 300, ...extra }) + "\n";

describe("against the real Python bridge playing a recording", () => {
  it("refuses a recorded answer unless the test switch is on", async () => {
    const path = await startBridge("hr_worn_4.jsonl", 100);
    const verdict = await checkPresence({ socketPath: path });
    expect(reasonOf(verdict)).toContain("recording");
  });

  it("accepts the worn recording with the switch on, and says it is recorded", async () => {
    const path = await startBridge("hr_worn_4.jsonl", 100);
    const verdict = await checkPresence({ socketPath: path, allowRecorded: true });
    expect(verdict).toMatchObject({ ok: true, answer: { source: "recorded", state: "READY" } });
  });

  it("refuses once the recording has been flat for the limit", async () => {
    const path = await startBridge("hr_offwrist.jsonl", 40);
    const verdict = await checkPresence({ socketPath: path, allowRecorded: true });
    expect(reasonOf(verdict)).toMatch(/does not look worn.*3\d seconds/);
  });

  it("still accepts the same recording a few seconds before the limit", async () => {
    const path = await startBridge("hr_offwrist.jsonl", 14);
    expect(await checkPresence({ socketPath: path, allowRecorded: true })).toMatchObject({ ok: true });
  });

  it("refuses when the bridge folder is opened up to others", async () => {
    const path = await startBridge("hr_worn_4.jsonl", 100);
    chmodSync(join(path, ".."), 0o755);
    const verdict = await checkPresence({ socketPath: path, allowRecorded: true });
    expect(reasonOf(verdict)).toContain("chmod 700");
  });
});

describe("when there is no bridge, or a strange one", () => {
  it("says no bridge is running", async () => {
    const dir = scratch();
    const verdict = await checkPresence({ socketPath: join(dir, "band.sock") });
    expect(reasonOf(verdict)).toContain("no band bridge is running");
  });

  it("refuses a folder that is a symlink", async () => {
    const dir = scratch();
    mkdirSync(join(dir, "real"), { mode: 0o700 });
    symlinkSync(join(dir, "real"), join(dir, "link"));
    const verdict = await checkPresence({ socketPath: join(dir, "link", "band.sock") });
    expect(verdict.ok).toBe(false);
  });

  it("refuses a socket that other users could write to", async () => {
    const path = await fakeBridge(answer());
    chmodSync(path, 0o666);
    const verdict = await checkPresence({ socketPath: path });
    expect(reasonOf(verdict)).toContain("chmod 600");
  });

  it("accepts a plain live READY answer", async () => {
    const path = await fakeBridge(answer());
    expect(await checkPresence({ socketPath: path })).toMatchObject({ ok: true, answer: { source: "live" } });
  });

  it.each([
    ["not json", "ready\n"],
    ["an array", "[]\n"],
    ["no newline", answer().trimEnd()],
    ["an extra key", answer({ ready: true })],
    ["another version", answer({ v: 2 })],
    ["an unknown source", answer({ source: "cloud" })],
    ["an unknown state", answer({ state: "ready" })],
    ["a negative duration", answer({ flat_ms: -1 })],
    ["a fractional duration", answer({ age_ms: 1.5 })],
    ["a string duration", answer({ age_ms: "5" })],
    ["a bridge-side error", '{"v":1,"error":"expected something else"}\n'],
    ["far too much", "x".repeat(5000) + "\n"],
    ["nothing", ""],
  ])("refuses %s", async (_name, reply) => {
    const path = await fakeBridge(reply);
    expect((await checkPresence({ socketPath: path })).ok).toBe(false);
  });

  it("refuses every state but READY, each with its own sentence", async () => {
    const reasons = new Set<string>();
    for (const state of ["WARMING", "FLAT", "SILENT", "OFFLINE"]) {
      const path = await fakeBridge(answer({ state }));
      const verdict = await checkPresence({ socketPath: path });
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) reasons.add(verdict.reason);
    }
    expect(reasons.size).toBe(4);
  });

  it("gives up on a bridge that never answers", async () => {
    const path = await fakeBridge(null, true);
    const verdict = await checkPresence({ socketPath: path, timeoutMs: 150 });
    expect(verdict).toEqual({ ok: false, reason: "the band bridge did not answer in time" });
  });
});

describe("settings", () => {
  it("finds the socket in ARAXIA_HOME, then in ~/.araxia", () => {
    expect(defaultSocketPath({ ARAXIA_HOME: "/x/y" })).toBe("/x/y/band.sock");
    expect(defaultSocketPath({})).toMatch(/\.araxia\/band\.sock$/);
  });

  it("reads the test switch only when it is exactly 1", () => {
    expect(allowRecordedFromEnv({ ARAXIA_ALLOW_RECORDED_PRESENCE: "1" })).toBe(true);
    for (const value of ["0", "true", "", "yes"]) {
      expect(allowRecordedFromEnv({ ARAXIA_ALLOW_RECORDED_PRESENCE: value })).toBe(false);
    }
    expect(allowRecordedFromEnv({})).toBe(false);
  });
});
