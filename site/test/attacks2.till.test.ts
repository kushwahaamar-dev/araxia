import { describe, expect, it } from "vitest";
import { fromB64u, type Action } from "@araxia/core";
import { makeOrder, pay, pinKey, startVisit as start } from "../server/till.js";
import { clock, ctxFor, encode, jsonOf, makeStore, post, signOrder, startVisit } from "./helpers.js";
import { newKey, registration } from "../../packages/core/test/authenticator.js";

// Round 2. A failing test means the till paid when it should not have, or paid twice.
async function till() {
  const c = clock();
  const ctx = ctxFor(await makeStore("memory", c), c);
  const visit = await startVisit({ start, pin: pinKey }, ctx);
  const order = async (which: string) => makeOrder(post("/api/till/order", { visit: visit.id, order: which }), ctx);
  const answer = async (visitId: string, nonce: string, receipt: string) => (await jsonOf(await pay(post("/api/till/pay", { visit: visitId, order: nonce, receipt }), ctx))) as { outcome: string; failed: { id: string } | null };
  return { c, ctx, visit, order, answer };
}

describe("one visit's signature on another order", () => {
  it("a receipt for the cedar order handed in for the maple order's number", async () => {
    const t = await till();
    const maple = (await jsonOf(await t.order("maple"))).action as Action;
    const cedar = (await jsonOf(await t.order("cedar"))).action as Action;
    const receipt = encode(await signOrder(t.visit.signer, cedar));
    const out = await t.answer(t.visit.id, maple.nonce, receipt);
    expect(out.outcome).toBe("refused");
    expect(out.failed?.id).toBe("action");
  });

  it("a visit named with a slash, so that two names make one store key", async () => {
    const t = await till();
    const maple = (await jsonOf(await t.order("maple"))).action as Action;
    const receipt = encode(await signOrder(t.visit.signer, maple));
    const res = await pay(post("/api/till/pay", { visit: `${t.visit.id}/${maple.nonce.slice(0, 5)}`, order: maple.nonce.slice(5), receipt }), t.ctx);
    expect(res.status).toBe(404);
  });
});

describe("paying twice by racing", () => {
  it("thirty simultaneous attempts with one receipt pay once", async () => {
    const t = await till();
    const maple = (await jsonOf(await t.order("maple"))).action as Action;
    const receipt = encode(await signOrder(t.visit.signer, maple));
    const all = await Promise.all(Array.from({ length: 30 }, () => t.answer(t.visit.id, maple.nonce, receipt)));
    expect(all.filter((a) => a.outcome === "paid")).toHaveLength(1);
  });

  it("two registrations for one visit at the same moment keep one key", async () => {
    const t = await till();
    const started = await jsonOf(await start(post("/api/till/start", {}), t.ctx));
    const keys = [await newKey("ES256"), await newKey("ES256")];
    const regs = await Promise.all(keys.map((k) => registration(k, fromB64u(String(started.challenge)), { rpId: "araxia.test", origin: "https://araxia.test" })));
    const statuses = (await Promise.all(regs.map((reg) => pinKey(post("/api/till/pin", { visit: started.visit, registration: reg }), t.ctx)))).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
  });
});
