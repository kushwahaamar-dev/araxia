import {
  actionProblems,
  fromB64u,
  pinFromRegistration,
  verify,
  type Action,
  type PayAction,
  type PinnedKey,
  type Registration,
} from "@araxia/core";
import { HOUR, Refusal, guard, json, limit, newId, readJson, str, type Ctx } from "./http.js";

/** The shop's price list. The till builds every order from this, never from anything the visitor sends. */
export const ORDERS = {
  maple: { payee: "Maple Power", amount: "42.00", currency: "USD", memo: "Electric bill, account 3381, December" },
  cedar: { payee: "Cedar Self Storage", amount: "42.00", currency: "USD", memo: "Unit 14, December" },
} as const;
export type OrderName = keyof typeof ORDERS;

interface Visit {
  key: PinnedKey;
  rpId: string;
  origin: string;
}

const REGISTRATION_MS = 10 * 60_000;
const MAX_ORDERS = 12;

const isoSeconds = (ms: number): string => new Date(ms).toISOString().slice(0, 19) + "Z";

/** The origin the browser says it is on, accepted only if it is also the host this server was asked for. */
function requestOrigin(request: Request, ctx: Ctx): { origin: string; rpId: string } {
  const header = request.headers.get("origin");
  if (header === null) throw new Refusal(400, "The browser did not say which page is asking.");
  let url: URL;
  try {
    url = new URL(header);
  } catch {
    throw new Refusal(400, "The origin header is not an address.");
  }
  if (url.origin !== header || (url.protocol !== "https:" && url.protocol !== "http:")) throw new Refusal(400, "The origin header is not a web origin.");
  if (ctx.origins.length > 0 ? !ctx.origins.includes(header) : header !== `${url.protocol}//${request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? ""}`) {
    throw new Refusal(403, "This till only serves its own pages.");
  }
  return { origin: header, rpId: url.hostname };
}

async function loadVisit(ctx: Ctx, id: string): Promise<Visit> {
  const stored = await ctx.store.get(`visit/${id}`);
  if (stored === null) throw new Refusal(404, "This visit is over, or it never got a key. Start again.");
  return JSON.parse(stored) as Visit;
}

/** Starts a visit: a fresh registration challenge for the visitor's device. */
export function startVisit(request: Request, ctx: Ctx): Promise<Response> {
  return guard(async () => {
    const { origin, rpId } = requestOrigin(request, ctx);
    await limit(ctx, request, "till-start", 20, 3000, HOUR);
    const visit = newId();
    const challenge = newId(32);
    await ctx.store.set(`reg/${visit}`, JSON.stringify({ challenge, origin, rpId }), REGISTRATION_MS);
    return json(200, { visit, challenge, rpId, rpName: "Araxia demo till", userId: newId(16), keepsFor: HOUR });
  });
}

/** Checks the registration and pins the public key. The first key wins; a visit can never change it. */
export function pinKey(request: Request, ctx: Ctx): Promise<Response> {
  return guard(async () => {
    requestOrigin(request, ctx);
    await limit(ctx, request, "till-pin", 40, 6000, HOUR);
    const body = await readJson(request, 20_000);
    const visit = str(body, "visit", 64);
    const stored = await ctx.store.get(`reg/${visit}`);
    if (stored === null) throw new Refusal(404, "This visit is over, or it never started. Start again.");
    const reg = JSON.parse(stored) as { challenge: string; origin: string; rpId: string };
    const r = body.registration;
    if (typeof r !== "object" || r === null) throw new Refusal(400, "The registration is missing.");
    let key: PinnedKey;
    try {
      key = await pinFromRegistration(r as Registration, { challenge: fromB64u(reg.challenge), rpIds: [reg.rpId], origins: [reg.origin] });
    } catch (e) {
      throw new Refusal(422, `The till did not accept that registration: ${e instanceof Error ? e.message : "it could not be read"}.`);
    }
    const record: Visit = { key, rpId: reg.rpId, origin: reg.origin };
    if (!(await ctx.store.claim(`visit/${visit}`, JSON.stringify(record), HOUR))) {
      throw new Refusal(409, "This visit already has a key, and the till keeps the first one.");
    }
    return json(200, { pinned: key, rpId: reg.rpId, origin: reg.origin });
  });
}

/** Builds an order on the till's side. The visitor can ask for one by name and nothing more. */
export function makeOrder(request: Request, ctx: Ctx): Promise<Response> {
  return guard(async () => {
    requestOrigin(request, ctx);
    await limit(ctx, request, "till-order", 120, 20_000, HOUR);
    const body = await readJson(request, 2000);
    const visit = str(body, "visit", 64);
    const which = str(body, "order", 16);
    if (!Object.hasOwn(ORDERS, which)) throw new Refusal(400, "The shop does not sell that.");
    await loadVisit(ctx, visit);
    if ((await ctx.store.incr(`orders/${visit}`, HOUR)) > MAX_ORDERS) throw new Refusal(429, "This visit has used all its orders. Start again.");
    const asked = Math.floor(ctx.now() / 1000) * 1000;
    const action: PayAction = {
      v: 2,
      kind: "pay",
      for: ctx.tillId,
      nonce: newId(32),
      asked: isoSeconds(asked),
      until: isoSeconds(asked + ctx.approvalMs),
      ...ORDERS[which as OrderName],
    };
    if (actionProblems(action).length > 0) throw new Error("the till built an order it cannot show");
    await ctx.store.set(`order/${visit}/${action.nonce}`, JSON.stringify(action), HOUR);
    return json(200, { action });
  });
}

export interface TillCheck {
  id: string;
  status: "pass" | "fail" | "skip";
  sentence: string;
}

const spentCheck: TillCheck = { id: "nonce", status: "fail", sentence: "This approval was already used. The till carries out each one once." };

/**
 * One attempt to be paid. The till rebuilds nothing from the receipt: it looks up the order it
 * made itself, runs every check against that, and only then claims the single-use number.
 */
export function pay(request: Request, ctx: Ctx): Promise<Response> {
  return guard(async () => {
    requestOrigin(request, ctx);
    await limit(ctx, request, "till-pay", 200, 40_000, HOUR);
    const body = await readJson(request);
    const visitId = str(body, "visit", 64);
    const nonce = str(body, "order", 64);
    const receipt = str(body, "receipt", 270_000);
    const visit = await loadVisit(ctx, visitId);
    const stored = await ctx.store.get(`order/${visitId}/${nonce}`);
    if (stored === null) throw new Refusal(404, "The till has no such order on this visit.");
    const expected = JSON.parse(stored) as Action;

    const verdict = await verify(receipt, {
      expected,
      keys: [visit.key],
      rpIds: [visit.rpId],
      origins: [visit.origin],
      now: ctx.now(),
    });
    const failed = verdict.checks.find((c) => c.status === "fail") ?? null;
    let checks: TillCheck[] = verdict.checks;
    let outcome: "paid" | "refused" = "refused";
    let first: TillCheck | null = failed;
    if (verdict.ok) {
      if (await ctx.store.claim(`spent/${visitId}/${nonce}`, "1", HOUR)) {
        outcome = "paid";
        first = null;
      } else {
        first = spentCheck;
        checks = [...checks, spentCheck];
      }
    }
    const paid = outcome === "paid" ? await ctx.store.incr(`paid/${visitId}`, HOUR) : Number((await ctx.store.get(`paid/${visitId}`)) ?? 0);
    return json(200, { outcome, failed: first, checks, paid });
  });
}
