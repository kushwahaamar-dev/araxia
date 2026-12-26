import { toB64u, type Bytes } from "@araxia/core";
import type { Clock, Store } from "./store.js";

export interface Ctx {
  store: Store;
  now: Clock;
  /** Origins the till will pin. Empty means the origin the request itself came from. */
  origins: readonly string[];
  /** Name the till gives itself in every action it builds. */
  tillId: string;
  /** How long an approval stays valid, in milliseconds. */
  approvalMs: number;
  /** The longest a mailbox question is held open, in milliseconds. 0 answers at once. */
  holdMs: number;
}

export const HOUR = 3_600_000;

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export const fail = (status: number, sentence: string): Response => json(status, { error: sentence });

export class Refusal extends Error {
  constructor(
    readonly status: number,
    sentence: string,
  ) {
    super(sentence);
  }
}

/** Runs a handler; a Refusal becomes its plain sentence, anything else becomes a generic 500 with nothing leaked. */
export async function guard(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof Refusal) return fail(e.status, e.message);
    console.error("request failed:", e instanceof Error ? e.message : "unknown error");
    return fail(500, "The server hit an error it did not expect.");
  }
}

export async function readBytes(request: Request, max: number): Promise<Bytes> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > max) throw new Refusal(413, "That request is larger than this server accepts.");
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.length > max) throw new Refusal(413, "That request is larger than this server accepts.");
  return body;
}

export async function readJson(request: Request, max = 300_000): Promise<Record<string, unknown>> {
  const bytes = await readBytes(request, max);
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Refusal(400, "The request body is not valid JSON.");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Refusal(400, "The request body must be a JSON object.");
  return value as Record<string, unknown>;
}

export function str(body: Record<string, unknown>, key: string, max = 4096): string {
  const v = body[key];
  if (typeof v !== "string" || v.length === 0 || v.length > max) throw new Refusal(400, `The field "${key}" is missing or not text.`);
  return v;
}

/** The address the request came from, as far as the host in front of us says. Only a hash of it is ever stored. */
export function clientAddress(request: Request): string {
  const forwarded = request.headers.get("x-vercel-forwarded-for") ?? request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || "unknown";
}

async function shortHash(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return toB64u(new Uint8Array(d).subarray(0, 12));
}

/**
 * Fixed-window rate limits that need no login: one per client address and one for everybody,
 * so a crowd of addresses still cannot fill the store. Throws a 429 when either is spent.
 */
export async function limit(ctx: Ctx, request: Request, scope: string, perClient: number, everyone: number, windowMs: number): Promise<void> {
  const slot = Math.floor(ctx.now() / windowMs);
  const who = await shortHash(clientAddress(request));
  const mine = await ctx.store.incr(`rl/${scope}/${who}/${slot}`, windowMs);
  const all = await ctx.store.incr(`rl/${scope}/all/${slot}`, windowMs);
  if (mine > perClient || all > everyone) {
    throw new Refusal(429, mine > perClient ? "Too many requests from this address. Wait a minute and try again." : "The demo is busy. Try again in a few minutes.");
  }
}

export const newId = (bytes = 16): string => toB64u(crypto.getRandomValues(new Uint8Array(bytes)));
