import { describe, expect, it } from "vitest";
import { putMessage } from "../server/mailbox.js";
import { makeOrder, pay, pinKey, startVisit as start } from "../server/till.js";
import { clock, ctxFor, encode, jsonOf, makeStore, ORIGIN, post, signOrder, startVisit } from "./helpers.js";
import { newKey, registration } from "../../packages/core/test/authenticator.js";
import { fromB64u, toB64u, type Action } from "@araxia/core";

// Attacks on the demo till and the mailbox. A failing test means the attack worked.
async function till() {
  const c = clock();
  const ctx = ctxFor(await makeStore("memory", c), c);
  const visit = await startVisit({ start, pin: pinKey }, ctx);
  const order = async (which: string) => makeOrder(post("/api/till/order", { visit: visit.id, order: which }), ctx);
  return { c, ctx, visit, order };
}

describe("asking the till for something it does not sell", () => {
  it.each(["toString", "__proto__", "constructor", "hasOwnProperty"])("%s is a plain refusal, not a server error", async (name) => {
    const t = await till();
    expect((await t.order(name)).status).toBe(400);
  });

  it("a refused name does not use up one of the visit's twelve orders", async () => {
    const t = await till();
    for (let i = 0; i < 20; i++) await t.order("toString");
    expect((await t.order("maple")).status).toBe(200);
  });
});

describe("paying with something that is not this visit's", () => {
  it("a receipt signed by another visitor's key for the same order", async () => {
    const a = await till();
    const action = ((await jsonOf(await a.order("maple"))).action as Action);
    const thief = await newKey("ES256");
    const answer = (await (await pay(post("/api/till/pay", { visit: a.visit.id, order: action.nonce, receipt: encode(await signOrder(thief, action)) }), a.ctx)).json()) as { outcome: string };
    expect(answer.outcome).toBe("refused");
  });

  it("a second key for a visit that already has one", async () => {
    const t = await till();
    const started = await jsonOf(await start(post("/api/till/start", {}), t.ctx));
    const keys = [await newKey("ES256"), await newKey("ES256")];
    const answers: number[] = [];
    for (const k of keys) {
      const reg = await registration(k, fromB64u(String(started.challenge)), { rpId: "araxia.test", origin: ORIGIN });
      answers.push((await pinKey(post("/api/till/pin", { visit: started.visit, registration: reg }), t.ctx)).status);
    }
    expect(answers).toEqual([200, 409]);
  });

  it("another visit's order number", async () => {
    const a = await till();
    const b = await till();
    const action = ((await jsonOf(await b.order("maple"))).action as Action);
    const answer = await pay(post("/api/till/pay", { visit: a.visit.id, order: action.nonce, receipt: encode(await signOrder(a.visit.signer, action)) }), a.ctx);
    expect(answer.status).toBe(404);
  });
});

describe("the mailbox", () => {
  const put = (id: string, n: number): Request =>
    new Request(`${ORIGIN}/api/box/${id}/${n}`, { method: "PUT", body: new Uint8Array(40), headers: { "x-real-ip": "203.0.113.9" } });

  it("keeps working for a pairing that has asked more than 500 questions", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore("memory", c), c);
    const id = toB64u(new Uint8Array(16).fill(5));
    // the gate takes two numbers for every question, and it never starts over
    expect((await putMessage(put(id, 998), ctx)).status).toBe(201);
    expect((await putMessage(put(id, 1000), ctx)).status).toBe(201);
  });

  it("refuses a number that is not a number", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore("memory", c), c);
    const id = toB64u(new Uint8Array(16).fill(6));
    for (const n of ["-1", "1e3", "0x10", "%31"]) {
      const res = await putMessage(new Request(`${ORIGIN}/api/box/${id}/${n}`, { method: "PUT", body: new Uint8Array(40) }), ctx);
      expect(res.status, n).toBe(400);
    }
  });
});
