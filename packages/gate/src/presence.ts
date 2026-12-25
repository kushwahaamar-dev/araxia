import { lstat } from "node:fs/promises";
import { connect } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { TEST_BUILD } from "./testbuild.js";

// Asks the band bridge on this machine whether the band looks worn. The bridge speaks one
// JSON line over a Unix socket (bridge/server.py). This can only refuse: an answer that is
// missing, odd, late, recorded or not READY all come back as ok: false with a sentence.

export const STATES = ["READY", "WARMING", "FLAT", "SILENT", "OFFLINE"] as const;
export type BandState = (typeof STATES)[number];

export interface PresenceAnswer {
  source: "live" | "recorded";
  state: BandState;
  flatMs: number;
  ageMs: number;
}

export type PresenceVerdict = { ok: true; answer: PresenceAnswer } | { ok: false; reason: string };

export interface PresenceOptions {
  socketPath?: string;
  /** Test switch. Without it an answer labelled "recorded" is refused. */
  allowRecorded?: boolean;
  timeoutMs?: number;
}

const REQUEST = '{"v":1,"op":"presence"}\n';
const MAX_ANSWER_BYTES = 1024;
const ANSWER_KEYS = ["age_ms", "flat_ms", "source", "state", "v"];

export function defaultSocketPath(env: NodeJS.ProcessEnv = process.env): string {
  const home = env["ARAXIA_HOME"];
  return join(home !== undefined && home !== "" ? home : join(homedir(), ".araxia"), "band.sock");
}

export function allowRecordedFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return TEST_BUILD && env["ARAXIA_ALLOW_RECORDED_PRESENCE"] === "1";
}

export async function checkPresence(options: PresenceOptions = {}): Promise<PresenceVerdict> {
  const path = options.socketPath ?? defaultSocketPath();
  const refusal = await checkPermissions(path);
  if (refusal !== null) return { ok: false, reason: refusal };

  let line: string;
  try {
    line = await exchange(path, options.timeoutMs ?? 2000);
  } catch (error) {
    return { ok: false, reason: describeConnectionError(error, path) };
  }
  const answer = parseAnswer(line);
  if (answer === null) return { ok: false, reason: "the band bridge sent an answer this gate does not understand" };
  if (answer.source === "recorded" && options.allowRecorded !== true) {
    return { ok: false, reason: "the band bridge is playing a recording, which does not count as presence" };
  }
  if (answer.state !== "READY") return { ok: false, reason: explain(answer) };
  return { ok: true, answer };
}

function explain(answer: PresenceAnswer): string {
  switch (answer.state) {
    case "FLAT":
      return `the band does not look worn: its heart rate has not changed for ${Math.round(answer.flatMs / 1000)} seconds`;
    case "WARMING":
      return "the band just connected and its heart rate has not changed yet; try again in a few seconds";
    case "SILENT":
      return "the band has not sent a heart rate for a few seconds";
    case "OFFLINE":
      return "the band is not connected to the bridge";
    case "READY":
      return "the band looks worn";
  }
}

async function checkPermissions(path: string): Promise<string | null> {
  const uid = process.getuid?.();
  if (uid === undefined) return "presence needs a Unix machine";
  const folder = dirname(path);
  try {
    const dir = await lstat(folder);
    if (!dir.isDirectory() || dir.uid !== uid) return `${folder} is not a folder owned by you`;
    if ((dir.mode & 0o077) !== 0) return `${folder} is open to other users; run: chmod 700 ${folder}`;
    const socket = await lstat(path);
    if (!socket.isSocket() || socket.uid !== uid) return `${path} is not a socket owned by you`;
    if ((socket.mode & 0o077) !== 0) return `${path} is open to other users; run: chmod 600 ${path}`;
  } catch (error) {
    return describeConnectionError(error, path);
  }
  return null;
}

function describeConnectionError(error: unknown, path: string): string {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || code === "ECONNREFUSED") {
    return `no band bridge is running (nothing is listening on ${path})`;
  }
  if (code === "ETIMEDOUT") return "the band bridge did not answer in time";
  return `could not ask the band bridge: ${error instanceof Error ? error.message : String(error)}`;
}

function exchange(path: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    const chunks: Buffer[] = [];
    let size = 0;
    const fail = (error: Error): void => {
      socket.destroy();
      reject(error);
    };
    socket.setTimeout(timeoutMs, () => {
      fail(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }));
    });
    socket.on("error", fail);
    socket.on("connect", () => socket.write(REQUEST));
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > MAX_ANSWER_BYTES) fail(new Error("the answer was too long"));
    });
    socket.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (text.endsWith("\n")) resolve(text.slice(0, -1));
      else fail(new Error("the answer was cut off"));
    });
  });
}

function parseAnswer(line: string): PresenceAnswer | null {
  let body: unknown;
  try {
    body = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (Object.keys(record).sort().join() !== ANSWER_KEYS.join()) return null;
  const { v, source, state, flat_ms: flatMs, age_ms: ageMs } = record;
  if (v !== 1 || (source !== "live" && source !== "recorded")) return null;
  if (!STATES.some((s) => s === state)) return null;
  if (!isCount(flatMs) || !isCount(ageMs)) return null;
  return { source, state: state as BandState, flatMs, ageMs };
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
