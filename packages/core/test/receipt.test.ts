import fc from "fast-check";
import { beforeAll, describe, expect, it } from "vitest";
import { decodeReceipt, encodeReceipt, fromB64u, toB64u, verify, type Alg, type Receipt } from "../src/index.js";
import { newKey, type SoftKey } from "./authenticator.js";
import { NOW, ORIGINS, RP_IDS, pay, receiptFor } from "./fixtures.js";

const signers = {} as Record<Alg, SoftKey>;
beforeAll(async () => {
  for (const alg of ["ES256", "EdDSA"] as const) signers[alg] = await newKey(alg);
});

const check = (text: string, alg: Alg, expected = pay(1)) =>
  verify(text, { expected, keys: [signers[alg].key], rpIds: RP_IDS, origins: ORIGINS, now: NOW });

describe("receipt encoding", () => {
  it("round trips", async () => {
    const r = await receiptFor(signers.ES256, pay(1));
    expect(decodeReceipt(encodeReceipt(r))).toEqual(r);
  });

  it("is deterministic for a given receipt", async () => {
    const r = await receiptFor(signers.ES256, pay(1));
    expect(encodeReceipt(r)).toBe(encodeReceipt(structuredClone(r)));
  });

  it("is refused when it is neither JSON nor base64url", () => {
    for (const t of ["", "!!", toB64u(new Uint8Array([0xff, 0xfe])), toB64u(new TextEncoder().encode("[]"))]) {
      expect(() => decodeReceipt(t)).toThrow();
    }
  });
});

describe("a valid receipt", () => {
  it.each(["ES256", "EdDSA"] as const)("passes every check with %s", async (alg) => {
    const verdict = await check(encodeReceipt(await receiptFor(signers[alg], pay(1))), alg);
    expect(verdict.ok).toBe(true);
    expect(verdict.checks.every((c) => c.status === "pass")).toBe(true);
  });

  it("is refused when the expected action is another one with the same signature", async () => {
    const verdict = await check(encodeReceipt(await receiptFor(signers.ES256, pay(1))), "ES256", pay(2));
    expect(verdict.checks.filter((c) => c.status === "fail").map((c) => c.id)).toEqual(["action", "challenge"]);
  });
});

describe("flipping bytes", () => {
  it.each(["ES256", "EdDSA"] as const)("breaks a %s receipt at every single byte of its JSON", async (alg) => {
    const text = encodeReceipt(await receiptFor(signers[alg], pay(1)));
    const bytes = fromB64u(text);
    expect(bytes.length).toBeGreaterThan(500);
    let accepted = 0;
    for (let i = 0; i < bytes.length; i++) {
      for (const mask of [0x01, 0xff]) {
        const copy = bytes.slice();
        copy[i]! ^= mask;
        const verdict = await check(toB64u(copy), alg);
        if (verdict.ok) accepted++;
      }
    }
    expect(accepted).toBe(0);
  });

  it("breaks at every character of the base64url text", async () => {
    const text = encodeReceipt(await receiptFor(signers.ES256, pay(1)));
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let accepted = 0;
    for (let i = 0; i < text.length; i++) {
      const swap = alphabet[(alphabet.indexOf(text[i]!) + 1) % 64]!;
      if ((await check(text.slice(0, i) + swap + text.slice(i + 1), "ES256")).ok) accepted++;
    }
    expect(accepted).toBe(0);
  });

  it("never throws for random bytes or a truncated receipt", async () => {
    const text = encodeReceipt(await receiptFor(signers.ES256, pay(1)));
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 300 }), fc.nat(text.length), async (junk, cut) => {
        for (const t of [toB64u(junk), text.slice(0, cut), junk.join(",")]) {
          const verdict = await check(t, "ES256");
          expect(verdict.ok).toBe(t === text);
        }
      }),
      { numRuns: 60 },
    );
  });

  it("rejects a receipt with a field swapped in from a receipt for another action", async () => {
    const a = await receiptFor(signers.ES256, pay(1));
    const b = await receiptFor(signers.ES256, pay(2));
    for (const field of ["authenticatorData", "clientDataJSON", "signature"] as const) {
      const mixed: Receipt = { action: a.action, response: { ...a.response, [field]: b.response[field] } };
      const same = a.response[field] === b.response[field];
      expect((await check(encodeReceipt(mixed), "ES256")).ok).toBe(same);
    }
  });
});
