import { fromB64u, toB64u } from "@araxia/core";
import { HOUR, Refusal, guard, limit, readBytes, type Ctx } from "./http.js";

export const MAX_MESSAGE = 32 * 1024;
const MAX_WAIT_MS = 25_000;
const POLL_MS = 400;
const ID = /^[A-Za-z0-9_-]{22}$/;

/** The address is /api/box/:id/:n. On Vercel a rewrite also puts id and n in the query, whichever form the function sees. */
function slot(url: URL): { key: string; wait: number } {
  const [, api, box, pathId = "", pathN = "", ...rest] = url.pathname.split("/");
  const fromPath = api === "api" && box === "box" && rest.length === 0;
  const id = url.searchParams.get("id") ?? (fromPath ? pathId : "");
  const n = url.searchParams.get("n") ?? (fromPath ? pathN : "");
  const number = /^\d{1,9}$/.test(n) ? Number(n) : -1;
  if (!ID.test(id) || number < 0) throw new Refusal(400, "The mailbox address is not valid.");
  const waitText = url.searchParams.get("wait") ?? "0";
  const wait = /^\d{1,2}$/.test(waitText) ? Math.min(Number(waitText) * 1000, MAX_WAIT_MS) : 0;
  return { key: `mb/${id}/${number}`, wait };
}

/** Stores one sealed message under a number. The server sees only random ids, sizes and times. */
export function putMessage(request: Request, ctx: Ctx): Promise<Response> {
  return guard(async () => {
    const { key } = slot(new URL(request.url));
    await limit(ctx, request, "box-put", 60, 1000, 60_000);
    // each message is kept for an hour, so this is also the most the mailbox can hold: about 130 MB
    await limit(ctx, request, "box-put-hour", 400, 3000, HOUR);
    const body = await readBytes(request, MAX_MESSAGE);
    if (body.length < 28) throw new Refusal(400, "A sealed message is at least 28 bytes.");
    if (!(await ctx.store.claim(key, toB64u(body), HOUR))) throw new Refusal(409, "That number already holds a message.");
    return new Response(null, { status: 201, headers: { "cache-control": "no-store" } });
  });
}

/** Returns the message, or 204 once the wait ends with nothing there. */
export function getMessage(request: Request, ctx: Ctx, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<Response> {
  return guard(async () => {
    const { key, wait } = slot(new URL(request.url));
    await limit(ctx, request, "box-get", 120, 3000, 60_000);
    await limit(ctx, request, "box-get-day", 5000, 20_000, 24 * HOUR);
    const deadline = Date.now() + Math.min(wait, ctx.holdMs);
    for (;;) {
      const stored = await ctx.store.get(key);
      if (stored !== null) {
        return new Response(fromB64u(stored), { status: 200, headers: { "content-type": "application/octet-stream", "cache-control": "no-store" } });
      }
      if (Date.now() + POLL_MS > deadline) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
      await sleep(POLL_MS);
    }
  });
}
