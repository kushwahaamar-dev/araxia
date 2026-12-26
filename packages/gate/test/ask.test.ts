import { afterEach, describe, expect, it } from "vitest";
import { challengeFor, fromUtf8, open, openMailbox, newSecret, seal, toB64u, utf8, type JsonObject, type PayAction } from "@araxia/core";
import { assertion, newKey } from "../../core/test/authenticator.js";
import { approve, commonFields } from "../src/ask.js";
import { httpBox } from "../src/box.js";
import { startMemoryBox, type MemoryBox } from "../src/memory-box.js";
import { loadRefusals, readLog, saveConfig } from "../src/state.js";
import { rig, type Rig } from "./helpers.js";

let box: MemoryBox | undefined;
afterEach(() => box?.close());

const PORT = 0;

interface Phone {
  decide(action: PayAction): Promise<"sign" | "tamper" | "garbage" | "refuse">;
}

/** Plays the phone's side of the mailbox with a software key, the way the page does. */
async function withPhone(behaviour: Phone["decide"], opts: { holds?: boolean } = {}): Promise<Rig> {
  const r = await rig();
  box = await startMemoryBox(PORT, opts);
  const secret = newSecret();
  r.cfg.site = box.url;
  r.cfg.mailbox = { secret: toB64u(secret), next: 0 };
  r.cfg.keys[0]!.via = "phone";
  r.cfg.keys[0]!.rpId = "localhost";
  r.cfg.keys[0]!.origin = box.url;
  saveConfig(r.cfg, r.home);
  const m = await openMailbox(secret);
  const client = httpBox(box.url);
  const flaws = { rpId: "localhost", origin: box.url };
  void (async () => {
    for (let n = 0; ; n += 2) {
      let sealed: Uint8Array | null = null;
      while (sealed === null) sealed = await client.get(m.id, n, 2).catch(async () => (await new Promise((res) => setTimeout(res, 100)), null));
      const msg = JSON.parse(fromUtf8(await open(m, "to-phone", n, sealed))) as { action: PayAction };
      const what = await behaviour(msg.action);
      let reply: unknown;
      if (what === "refuse") reply = { type: "refuse", note: "no thanks" };
      else if (what === "garbage") {
        await client.put(m.id, n + 1, new Uint8Array(60).fill(7));
        continue;
      } else {
        const signedFor = what === "tamper" ? { ...msg.action, amount: "1.00" } : msg.action;
        reply = { type: "answer", response: await assertion(r.signer, await challengeFor(signedFor as unknown as JsonObject), flaws) };
      }
      await client.put(m.id, n + 1, await seal(m, "to-gate", n + 1, utf8(JSON.stringify(reply))));
    }
  })();
  return r;
}

const build = (r: Rig) => (): PayAction => ({ ...commonFields(r.cfg), kind: "pay", payee: "Maple Power", amount: "42.00", currency: "USD", memo: "bill" });

describe("asking through the mailbox", () => {
  it("accepts an answer that signs exactly the action", async () => {
    const r = await withPhone(() => Promise.resolve("sign"));
    const out = await approve(build(r), r.cfg, { via: "phone" });
    expect(out.ok).toBe(true);
    expect(readLog(r.home).map((e) => e.event)).toEqual(["asked", "approved"]);
  });

  it("keeps waiting through a busy server and a dropped connection, and does not hammer a mailbox that answers at once", async () => {
    let asked = 0;
    const r = await withPhone(async () => {
      // while the person decides, only the gate is asking
      const before = box!.asked();
      box!.trouble(500, "drop");
      await new Promise((res) => setTimeout(res, 7_000));
      asked = box!.asked() - before;
      return "sign";
    }, { holds: false });
    const out = await approve(build(r), r.cfg, { via: "phone" });
    expect(out.ok).toBe(true);
    // two failures and the rests between them; without rests this would be hundreds
    expect(asked).toBeGreaterThan(1);
    expect(asked).toBeLessThan(8);
  }, 20_000);

  it("rejects an answer that signs a different amount, and says which check failed", async () => {
    const r = await withPhone(() => Promise.resolve("tamper"));
    const out = await approve(build(r), r.cfg, { via: "phone" });
    expect(out).toMatchObject({ ok: false, why: "invalid" });
    expect(!out.ok && out.sentence).toMatch(/challenge is the hash of some other action/);
  });

  it("rejects bytes that do not decrypt", async () => {
    const r = await withPhone(() => Promise.resolve("garbage"));
    const out = await approve(build(r), r.cfg, { via: "phone" });
    expect(out).toMatchObject({ ok: false, why: "invalid" });
  });

  it("passes the refusal note on, and pauses after two refusals in a row", async () => {
    const r = await withPhone(() => Promise.resolve("refuse"));
    const first = await approve(build(r), r.cfg, { via: "phone" });
    expect(first).toMatchObject({ ok: false, why: "refused", note: "no thanks" });
    expect(loadRefusals(r.home).count).toBe(1);
    await approve(build(r), r.cfg, { via: "phone" });
    const third = await approve(build(r), r.cfg, { via: "phone" });
    expect(third).toMatchObject({ ok: false, why: "paused" });
    expect(loadRefusals(r.home).pausedUntil).toBeGreaterThan(Date.now());
  });

  it("starts the next question only after the first is answered", async () => {
    const seen: number[] = [];
    let open_ = 0;
    const r = await withPhone(async () => {
      open_++;
      seen.push(open_);
      await new Promise((res) => setTimeout(res, 150));
      open_--;
      return "sign";
    });
    const outs = await Promise.all([1, 2, 3].map(() => approve(build(r), r.cfg, { via: "phone" })));
    expect(outs.every((o) => o.ok)).toBe(true);
    expect(Math.max(...seen)).toBe(1);
    const nonces = outs.map((o) => (o.ok ? o.action.nonce : ""));
    expect(new Set(nonces).size).toBe(3);
  });

  it("does not need the other key to exist: an unpaired way of approving is reported", async () => {
    const r = await rig();
    r.cfg.keys.length = 0;
    expect(await approve(build(r), r.cfg)).toMatchObject({ ok: false, why: "unavailable" });
    void newKey;
  });
});
