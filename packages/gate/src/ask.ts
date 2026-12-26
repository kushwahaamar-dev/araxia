import { randomBytes } from "node:crypto";
import {
  encodeReceipt,
  fromUtf8,
  open,
  openMailbox,
  pinFromRegistration,
  seal,
  secretFromFragment,
  toB64u,
  utf8,
  verify,
  type Action,
  type Check,
  type JsonObject,
  type Receipt,
  type Registration,
} from "@araxia/core";
import { BoxBusy, BoxError, httpBox } from "./box.js";
import { restMs } from "./pace.js";
import { withAskLock } from "./lock.js";
import { startLocal } from "./local.js";
import { pageHash } from "./page.js";
import { openInBrowser, renderAction, renderQr, say, summarize } from "./terminal.js";
import { appendLog, invocation, loadRefusals, saveRefusals, stateDir, updateConfig, type Config, type PinnedEntry } from "./state.js";

export const TTL_SECONDS = 300;
const PAUSE_MS = 5 * 60 * 1000;

export type Outcome =
  | { ok: true; action: Action; receipt: Receipt; text: string; entry: PinnedEntry }
  | { ok: false; why: "refused" | "timeout" | "paused" | "busy" | "invalid" | "unavailable"; sentence: string; note?: string };

const isoSeconds = (ms: number): string => new Date(ms).toISOString().slice(0, 19) + "Z";

/** The fields every action shares, made when the question is about to be shown. */
export function commonFields(cfg: Config): { v: 2; for: string; nonce: string; asked: string; until: string } {
  const now = Math.floor(Date.now() / 1000) * 1000;
  return { v: 2, for: cfg.executor, nonce: toB64u(randomBytes(32)), asked: isoSeconds(now), until: isoSeconds(now + TTL_SECONDS * 1000) };
}

type Reply = { type: "answer"; response: Receipt["response"] } | { type: "refuse"; note: string } | { type: "enrolled"; registration: Registration } | { type: "error"; message: string };

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function chooseEntry(cfg: Config, via: "local" | "phone" | undefined): PinnedEntry | null {
  const want = via ?? (process.env.ARAXIA_VIA as "local" | "phone" | undefined) ?? (cfg.keys.some((k) => k.via === "phone") && cfg.mailbox ? "phone" : "local");
  return [...cfg.keys].reverse().find((k) => k.via === want) ?? null;
}

function failedChecks(checks: Check[]): string {
  return checks.filter((c) => c.status === "fail").map((c) => c.sentence).join(" ");
}

/** Sends a question to the page or phone and returns its reply, or null on timeout. */
async function exchange(cfg: Config, via: "local" | "phone", message: Record<string, unknown>, expectEnroll: boolean): Promise<Reply | null | "garbled"> {
  const timeoutMs = TTL_SECONDS * 1000;
  const deadline = performance.now() + timeoutMs;
  if (via === "local") {
    const token = toB64u(randomBytes(24));
    const session = await startLocal({ port: cfg.port, token, message, timeoutMs });
    const link = `http://localhost:${cfg.port}/${expectEnroll ? "pair" : "approve"}#local.${token}`;
    say(`Open this on this computer and touch the sensor:\n  ${link}\n  The page file's SHA-256 is ${pageHash()}`);
    openInBrowser(link);
    try {
      const reply = await session.reply;
      return isObject(reply) ? (reply as unknown as Reply) : null;
    } finally {
      session.close();
    }
  }
  if (!cfg.site || !cfg.mailbox) throw new Error("no phone is paired");
  const box = await openMailbox(secretFromFragment(cfg.mailbox.secret));
  const client = httpBox(cfg.site);
  const n = updateConfig((c) => {
    if (!c.mailbox) throw new Error("no phone is paired");
    c.mailbox.next += 2;
  }).mailbox!.next - 2;
  await client.put(box.id, n, await seal(box, "to-phone", n, utf8(JSON.stringify(message))));
  const link = `${cfg.site.replace(/\/+$/, "")}/${expectEnroll ? "pair" : "approve"}#${cfg.mailbox.secret}.${n}`;
  say(`Approve on your phone. If the page is not already open, scan this or open:\n${renderQr(link)}\n  ${link}`);
  const started = performance.now();
  let trouble: unknown = null;
  while (performance.now() < deadline) {
    const asked = performance.now();
    let sealed: Uint8Array | null = null;
    trouble = null;
    try {
      sealed = await client.get(box.id, n + 1, 25);
    } catch (e) {
      // a lost connection or a busy server is no answer yet; anything else the mailbox does wrong ends the question
      if (e instanceof BoxError && !(e instanceof BoxBusy)) throw e;
      trouble = e;
    }
    if (sealed === null) {
      const now = performance.now();
      const rest = restMs({ tookMs: now - asked, sinceStartMs: now - started, failed: trouble !== null, tooMany: trouble instanceof BoxBusy && trouble.status === 429 });
      await new Promise((r) => setTimeout(r, Math.max(0, Math.min(rest, deadline - now))));
      continue;
    }
    try {
      const reply = JSON.parse(fromUtf8(await open(box, "to-gate", n + 1, sealed))) as unknown;
      return isObject(reply) ? (reply as unknown as Reply) : "garbled";
    } catch {
      return "garbled";
    }
  }
  if (trouble !== null) say("The mailbox could not be reached at the end, so an answer may have been missed.");
  return null;
}

/**
 * Asks the person about one action. The action is built inside the lock, after any earlier question has
 * been answered, so its validity starts when the person can see it.
 */
export async function approve(build: () => Action, cfg: Config, opts: { via?: "local" | "phone"; ignorePause?: boolean } = {}): Promise<Outcome> {
  const home = stateDir();
  const paused = loadRefusals(home);
  if (!opts.ignorePause && Date.now() < paused.pausedUntil) {
    const until = new Date(paused.pausedUntil).toISOString().slice(11, 16);
    appendLog({ event: "paused", detail: `until ${until} UTC` });
    return { ok: false, why: "paused", sentence: `Asking is paused until ${until} UTC, because the last two requests were refused. Do not ask again until then.` };
  }
  const entry = chooseEntry(cfg, opts.via);
  if (!entry) return { ok: false, why: "unavailable", sentence: `No key is paired for that way of approving. Run ${invocation()} setup or ${invocation()} pair.` };

  const result = await withAskLock(home, TTL_SECONDS * 1000 * 2, (TTL_SECONDS + 120) * 1000, async (): Promise<Outcome> => {
    const action = build();
    const started = performance.now();
    say(renderAction(action));
    appendLog({ event: "asked", kind: action.kind, summary: summarize(action), nonce: action.nonce });
    const reply = await exchange(cfg, entry.via, { type: "ask", action, credentialId: entry.key.credentialId, executor: cfg.executor }, false);
    if (reply === null) return { ok: false, why: "timeout", sentence: "Nobody answered in time." };
    if (reply === "garbled") return { ok: false, why: "invalid", sentence: "The reply could not be read, so it was ignored." };
    if (reply.type === "refuse") {
      const note = typeof reply.note === "string" && reply.note.trim() !== "" ? reply.note.trim().slice(0, 200) : undefined;
      return { ok: false, why: "refused", sentence: "The person said no.", ...(note !== undefined ? { note } : {}) };
    }
    if (reply.type !== "answer") return { ok: false, why: "invalid", sentence: reply.type === "error" ? `The page reported a problem: ${reply.message}` : "The reply was not an answer." };
    const receipt: Receipt = { action: action as unknown as JsonObject, response: reply.response };
    let text: string;
    try {
      text = encodeReceipt(receipt);
    } catch {
      return { ok: false, why: "invalid", sentence: "The answer was not in the expected form." };
    }
    const verdict = await verify(text, { expected: action, keys: [entry.key], rpIds: [entry.rpId], origins: [entry.origin], now: Date.now() });
    if (!verdict.ok) return { ok: false, why: "invalid", sentence: `The answer did not pass: ${failedChecks(verdict.checks)}` };
    // The wall clock can be moved. The monotonic clock cannot, so it bounds how long this approval could have taken.
    if (performance.now() - started > (TTL_SECONDS + 60) * 1000) return { ok: false, why: "timeout", sentence: "The answer took longer than the request allowed." };
    return { ok: true, action, receipt, text, entry };
  });

  if (result === "busy") return { ok: false, why: "busy", sentence: "Another question has been open for a long time. Try again later." };
  const state = loadRefusals(home);
  if (result.ok) {
    appendLog({ event: "approved", kind: result.action.kind, nonce: result.action.nonce });
    saveRefusals({ count: 0, pausedUntil: 0 }, home);
  } else if (result.why === "refused") {
    const count = state.count + 1;
    appendLog({ event: "refused", detail: result.note ?? "" });
    saveRefusals(count >= 2 ? { count: 0, pausedUntil: Date.now() + PAUSE_MS } : { count, pausedUntil: 0 }, home);
  } else appendLog({ event: "blocked", detail: result.sentence });
  return result;
}

/** Asks the page or phone to make a new key and pins it. Used by setup and pair. */
export async function enrollKey(cfg: Config, via: "local" | "phone"): Promise<PinnedEntry> {
  const challenge = randomBytes(32);
  const userId = randomBytes(16);
  const message = { type: "enroll", challenge: toB64u(challenge), userId: toB64u(userId), userName: `araxia ${cfg.executor.slice(0, 6)}`, executor: cfg.executor };
  const rp = via === "local" ? { rpId: "localhost", origin: `http://localhost:${cfg.port}` } : { rpId: new URL(cfg.site!).hostname, origin: new URL(cfg.site!).origin };
  const reply = await exchange(cfg, via, message, true);
  if (reply === null) throw new Error("nobody answered in time");
  if (reply === "garbled" || reply.type !== "enrolled") throw new Error("the reply was not a new key");
  const key = await pinFromRegistration(reply.registration, { challenge, rpIds: [rp.rpId], origins: [rp.origin] });
  return { key, via, rpId: rp.rpId, origin: rp.origin, addedAt: new Date().toISOString() };
}
