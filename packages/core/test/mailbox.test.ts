import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { newSecret, type Direction, open, openMailbox, seal, secretFromFragment, secretToFragment, utf8 } from "../src/index.js";

describe("end-to-end mailbox", () => {
  it("round trips any message in either direction", async () => {
    const box = await openMailbox(newSecret());
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 500 }), fc.nat(1000), fc.constantFrom<Direction>("to-phone", "to-gate"), async (msg, seq, dir) => {
        const sealed = await seal(box, dir, seq, msg);
        expect([...(await open(box, dir, seq, sealed))]).toEqual([...msg]);
      }),
      { numRuns: 100 },
    );
  });

  it("refuses the wrong direction, the wrong sequence number, another secret and any changed byte", async () => {
    const box = await openMailbox(newSecret());
    const sealed = await seal(box, "to-phone", 7, utf8("pay Maple Power"));
    await expect(open(box, "to-gate", 7, sealed)).rejects.toThrow();
    await expect(open(box, "to-phone", 8, sealed)).rejects.toThrow();
    await expect(open(await openMailbox(newSecret()), "to-phone", 7, sealed)).rejects.toThrow();
    for (let i = 0; i < sealed.length; i++) {
      const copy = sealed.slice();
      copy[i]! ^= 1;
      await expect(open(box, "to-phone", 7, copy)).rejects.toThrow();
    }
    await expect(open(box, "to-phone", 7, sealed.slice(0, -1))).rejects.toThrow();
    await expect(open(box, "to-phone", 7, new Uint8Array(3))).rejects.toThrow();
  });

  it("does not repeat ciphertext for the same message", async () => {
    const box = await openMailbox(newSecret());
    const a = await seal(box, "to-gate", 1, utf8("same"));
    const b = await seal(box, "to-gate", 1, utf8("same"));
    expect([...a]).not.toEqual([...b]);
  });

  it("derives the same mailbox id on both sides, and a different one for another secret", async () => {
    const secret = newSecret();
    const phone = await openMailbox(secretFromFragment(secretToFragment(secret)));
    expect(phone.id).toBe((await openMailbox(secret)).id);
    expect((await openMailbox(newSecret())).id).not.toBe(phone.id);
    expect(phone.id).not.toContain(secretToFragment(secret));
  });

  it("requires a 32 byte secret and a sane sequence number", async () => {
    await expect(openMailbox(new Uint8Array(16))).rejects.toThrow();
    const box = await openMailbox(newSecret());
    await expect(seal(box, "to-gate", -1, utf8("x"))).rejects.toThrow();
    await expect(seal(box, "to-gate", 1.5, utf8("x"))).rejects.toThrow();
  });
});
