import { describe, expect, it } from "vitest";
import { newKey } from "../../packages/core/test/authenticator.js";
import { pay, makeOrder, pinKey, startVisit as start } from "../server/till.js";
import { clock, ctxFor, encode, jsonOf, makeStore, post, signOrder, startVisit, type PayAnswer, type StoreKind } from "./helpers.js";
import type { Action } from "@araxia/core";

const handlers = { start, pin: pinKey };

async function setup(kind: StoreKind) {
  const c = clock();
  const store = await makeStore(kind, c);
  const ctx = ctxFor(store, c);
  const visit = await startVisit(handlers, ctx);
  const order = async (which = "maple"): Promise<Action> => ((await jsonOf(await makeOrder(post("/api/till/order", { visit: visit.id, order: which }), ctx))).action as Action);
  const attempt = async (nonce: string, receipt: string): Promise<PayAnswer> => (await (await pay(post("/api/till/pay", { visit: visit.id, order: nonce, receipt }), ctx)).json()) as PayAnswer;
  return { c, ctx, visit, order, attempt, store };
}

describe.each<StoreKind>(["memory", "postgres"])("the till (%s)", (kind) => {
  it("pays an honest approval once and refuses the same one again", async () => {
    const t = await setup(kind);
    const action = await t.order();
    const text = encode(await signOrder(t.visit.signer, action));
    const first = await t.attempt(action.nonce, text);
    expect(first.outcome).toBe("paid");
    expect(first.paid).toBe(1);
    const again = await t.attempt(action.nonce, text);
    expect(again.outcome).toBe("refused");
    expect(again.failed?.id).toBe("nonce");
    expect(again.paid).toBe(1);
  });

  it("carries out an approval once when ten requests arrive together", async () => {
    const t = await setup(kind);
    const action = await t.order();
    const text = encode(await signOrder(t.visit.signer, action));
    const answers = await Promise.all(Array.from({ length: 10 }, () => t.attempt(action.nonce, text)));
    expect(answers.filter((a) => a.outcome === "paid")).toHaveLength(1);
    expect(answers.filter((a) => a.failed?.id === "nonce")).toHaveLength(9);
    expect(Math.max(...answers.map((a) => a.paid))).toBe(1);
  });

  it("refuses a changed amount on the action check and burns nothing", async () => {
    const t = await setup(kind);
    const action = (await t.order()) as Action & { amount: string };
    const forged = await signOrder(t.visit.signer, { ...action, amount: "4200.00" } as Action, action);
    const answer = await t.attempt(action.nonce, encode(forged));
    expect(answer.outcome).toBe("refused");
    expect(answer.failed?.id).toBe("action");
    const honest = await t.attempt(action.nonce, encode(await signOrder(t.visit.signer, action)));
    expect(honest.outcome).toBe("paid");
  });

  it("refuses a different payee", async () => {
    const t = await setup(kind);
    const action = (await t.order()) as Action & { payee: string };
    const answer = await t.attempt(action.nonce, encode(await signOrder(t.visit.signer, { ...action, payee: "Maple Powr" } as Action, action)));
    expect(answer.failed?.id).toBe("action");
  });

  it("refuses an approval used for another order, even one for the same amount", async () => {
    const t = await setup(kind);
    const maple = await t.order("maple");
    const cedar = await t.order("cedar");
    const answer = await t.attempt(cedar.nonce, encode(await signOrder(t.visit.signer, maple)));
    expect(answer.outcome).toBe("refused");
    expect(answer.failed?.id).toBe("action");
  });

  it("refuses an approval after its time is up, and says so on the time check alone", async () => {
    const t = await setup(kind);
    const action = await t.order();
    const text = encode(await signOrder(t.visit.signer, action));
    t.c.t += 61_000;
    const answer = await t.attempt(action.nonce, text);
    expect(answer.outcome).toBe("refused");
    expect(answer.failed?.id).toBe("time");
    expect(answer.checks.filter((c) => c.status === "fail")).toHaveLength(1);
  });

  it("refuses a signature from a key the visit did not pin", async () => {
    const t = await setup(kind);
    const action = await t.order();
    const stranger = await newKey("ES256");
    const answer = await t.attempt(action.nonce, encode(await signOrder(stranger, action)));
    expect(answer.failed?.id).toBe("credential");
  });

  it("does not know the keys of other visits", async () => {
    const t = await setup(kind);
    const other = await startVisit(handlers, t.ctx, { "x-real-ip": "203.0.113.8" });
    const action = await t.order();
    const answer = await t.attempt(action.nonce, encode(await signOrder(other.signer, action)));
    expect(answer.outcome).toBe("refused");
    expect(answer.failed?.id).toBe("credential");
  });

  it("refuses garbage as a receipt on the format check", async () => {
    const t = await setup(kind);
    const action = await t.order();
    const answer = await t.attempt(action.nonce, "not-a-receipt");
    expect(answer.failed?.id).toBe("format");
  });

  it("keeps the first key of a visit", async () => {
    const t = await setup(kind);
    const again = await pinKey(post("/api/till/pin", { visit: t.visit.id, registration: {} }), t.ctx);
    expect(again.status).toBe(422);
  });
});
