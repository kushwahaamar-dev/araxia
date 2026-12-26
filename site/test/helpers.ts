import { PGlite } from "@electric-sql/pglite";
import { challengeFor, encodeReceipt, fromB64u, toB64u, type Action, type JsonObject, type Receipt } from "@araxia/core";
import { assertion, newKey, registration, type SoftKey } from "../../packages/core/test/authenticator.js";
import type { Ctx } from "../server/http.js";
import { postgresStore } from "../server/pgstore.js";
import { MemoryStore, type Store } from "../server/store.js";

export const ORIGIN = "https://araxia.test";

export interface Clock {
  t: number;
  now: () => number;
}

export function clock(start = Date.parse("2026-12-25T10:00:00Z")): Clock {
  const c: Clock = { t: start, now: () => c.t };
  return c;
}

export type StoreKind = "memory" | "postgres";

export async function makeStore(kind: StoreKind, c: Clock): Promise<Store> {
  if (kind === "memory") return new MemoryStore(c.now);
  const db = new PGlite();
  return postgresStore(db, c.now);
}

export const ctxFor = (store: Store, c: Clock, over: Partial<Ctx> = {}): Ctx => ({
  store,
  now: c.now,
  origins: [],
  tillId: "araxia-test-till",
  approvalMs: 60_000,
  holdMs: 25_000,
  ...over,
});

export function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { origin: ORIGIN, "x-forwarded-host": "araxia.test", "content-type": "application/json", "x-real-ip": "203.0.113.7", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

export async function jsonOf(r: Response): Promise<Record<string, unknown>> {
  return (await r.json()) as Record<string, unknown>;
}

export interface PayAnswer {
  outcome: "paid" | "refused";
  failed: { id: string; sentence: string } | null;
  checks: { id: string; status: string }[];
  paid: number;
}

export interface Visit {
  id: string;
  signer: SoftKey;
}

type Handler = (request: Request, ctx: Ctx) => Promise<Response>;

/** Walks the start of a visit the way the page does: start, make a key, pin it. */
export async function startVisit(h: { start: Handler; pin: Handler }, ctx: Ctx, headers: Record<string, string> = {}): Promise<Visit> {
  const started = await jsonOf(await h.start(post("/api/till/start", {}, headers), ctx));
  const signer = await newKey("ES256");
  const reg = await registration(signer, fromB64u(String(started.challenge)), { rpId: "araxia.test", origin: ORIGIN });
  const pinned = await h.pin(post("/api/till/pin", { visit: started.visit, registration: reg }, headers), ctx);
  if (pinned.status !== 200) throw new Error(`pin failed: ${JSON.stringify(await pinned.json())}`);
  return { id: String(started.visit), signer };
}

export async function signOrder(signer: SoftKey, action: Action, signedAction: Action = action): Promise<Receipt> {
  const challenge = await challengeFor(signedAction as unknown as JsonObject);
  return { action: structuredClone(action) as unknown as JsonObject, response: await assertion(signer, challenge, { rpId: "araxia.test", origin: ORIGIN }) };
}

export const encode = (r: Receipt): string => encodeReceipt(r);
export { toB64u };
