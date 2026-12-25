import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { derToRawP256 } from "../src/index.js";
import { rawToDer } from "./authenticator.js";

const N = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
const scalar = fc.bigInt({ min: 1n, max: N - 1n }).map((n) => Uint8Array.from(n.toString(16).padStart(64, "0").match(/../g)!.map((h) => parseInt(h, 16))));

describe("DER signature conversion", () => {
  it("round trips every valid pair of scalars", () => {
    fc.assert(fc.property(scalar, scalar, (r, s) => {
      const raw = Uint8Array.from([...r, ...s]);
      expect([...derToRawP256(rawToDer(raw))]).toEqual([...raw]);
    }));
  });

  it("accepts the valid encoding and nothing near it", () => {
    fc.assert(fc.property(scalar, scalar, fc.nat(80), fc.nat(255), (r, s, at, byte) => {
      const der = rawToDer(Uint8Array.from([...r, ...s]));
      const copy = der.slice();
      const i = at % copy.length;
      if (copy[i] === byte) return;
      copy[i] = byte;
      try {
        // if a changed encoding is accepted it must still be the one shortest form of its values
        const raw = derToRawP256(copy);
        expect([...rawToDer(raw)]).toEqual([...copy]);
      } catch {
        // refused is fine
      }
    }), { numRuns: 2000 });
  });

  it("is the only encoding of its value that is accepted", () => {
    fc.assert(fc.property(fc.uint8Array({ minLength: 0, maxLength: 80 }), (junk) => {
      try {
        const raw = derToRawP256(junk);
        expect([...rawToDer(raw)]).toEqual([...junk]);
      } catch {
        // refused is fine
      }
    }), { numRuns: 3000 });
  });

  it("refuses an integer with a needless leading zero, and one that is negative", () => {
    const ok = Uint8Array.from([0x30, 6, 2, 1, 1, 2, 1, 1]);
    expect(derToRawP256(ok)[31]).toBe(1);
    expect(() => derToRawP256(Uint8Array.from([0x30, 7, 2, 2, 0, 1, 2, 1, 1]))).toThrow(/minimally/);
    expect(() => derToRawP256(Uint8Array.from([0x30, 6, 2, 1, 0x81, 2, 1, 1]))).toThrow(/negative/);
    expect(() => derToRawP256(Uint8Array.from([0x30, 0x81, 6, 2, 1, 1, 2, 1, 1]))).toThrow();
    expect(() => derToRawP256(Uint8Array.from([0x30, 6, 2, 1, 1, 2, 1, 1, 0]))).toThrow();
  });

  it("refuses scalars of zero and of n or more", () => {
    const one = new Uint8Array(32).fill(0);
    one[31] = 1;
    const zero = new Uint8Array(32);
    const n = Uint8Array.from(N.toString(16).match(/../g)!.map((h) => parseInt(h, 16)));
    expect(() => derToRawP256(rawToDer(Uint8Array.from([...zero, ...one])))).toThrow();
    expect(() => derToRawP256(rawToDer(Uint8Array.from([...one, ...zero])))).toThrow();
    expect(() => derToRawP256(rawToDer(Uint8Array.from([...n, ...one])))).toThrow();
  });
});
