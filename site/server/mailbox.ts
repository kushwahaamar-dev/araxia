import { fromB64u, toB64u } from "@araxia/core";
import { HOUR, Refusal, guard, limit, readBytes, type Ctx } from "./http.js";

const MAX_MESSAGE = 8192;
const MAX_SEQ = 63;
const ID = /^[A-Za-z0-9_-]{22}$/;

function slot(url: URL): string {
  const id = url.searchParams.get("id") ?? "";
  const dir = url.searchParams.get("dir") ?? "";
  const seqText = url.searchParams.get("seq") ?? "";
  const seq = /^\d{1,2}$/.test(seqText) ? Number(seqText) : -1;
  if (!ID.test(id) || (dir !== "to-phone" && dir !== "to-gate") || seq < 0 || seq > MAX_SEQ) {
    throw new Refusal(400, "The mailbox address is not valid.");
  }
  return `mb/${id}/${dir}/${seq}`;
}

/** Stores one sealed message in one numbered slot. The server never sees anything but random ids, sizes and times. */
export function putMessage(request: Request, ctx: Ctx): Promise<Response> {
  return guard(async () => {
    const key = slot(new URL(request.url));
    await limit(ctx, request, "mailbox-put", 120, 6000, 60_000);
    const body = await readBytes(request, MAX_MESSAGE);
    if (body.length < 28) throw new Refusal(400, "A sealed message is at least 28 bytes.");
    if (!(await ctx.store.claim(key, toB64u(body), HOUR))) throw new Refusal(409, "That slot already holds a message.");
    return new Response(null, { status: 201, headers: { "cache-control": "no-store" } });
  });
}

export function getMessage(request: Request, ctx: Ctx): Promise<Response> {
  return guard(async () => {
    const key = slot(new URL(request.url));
    await limit(ctx, request, "mailbox-get", 900, 60_000, 60_000);
    const stored = await ctx.store.get(key);
    if (stored === null) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    return new Response(fromB64u(stored), { status: 200, headers: { "content-type": "application/octet-stream", "cache-control": "no-store" } });
  });
}
