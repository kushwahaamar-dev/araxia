import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { canonicalize, fromB64u, parseJson, toB64u, type Json } from "../src/index.js";

const file = JSON.parse(readFileSync(new URL("../vectors/canonical.json", import.meta.url), "utf8")) as {
  numbers: { ieee754: string; text: string }[];
  documents: { name: string; input: string; output: string }[];
  rejected: { name: string; input: string }[];
};

describe("RFC 8785 vectors", () => {
  it.each(file.numbers)("number $ieee754 is written as $text", ({ ieee754, text }) => {
    const view = new DataView(new ArrayBuffer(8));
    view.setBigUint64(0, BigInt(`0x${ieee754}`));
    expect(canonicalize(view.getFloat64(0))).toBe(text);
  });

  it.each(file.documents)("$name", ({ input, output }) => {
    expect(canonicalize(parseJson(input))).toBe(output);
  });

  it.each(file.rejected)("rejects $name", ({ input }) => {
    expect(() => parseJson(input)).toThrow();
  });

  it("refuses values JSON cannot carry", () => {
    expect(() => canonicalize(NaN)).toThrow();
    expect(() => canonicalize(Infinity)).toThrow();
    expect(() => canonicalize("\ud800")).toThrow();
  });

  it("keeps __proto__ as an ordinary key", () => {
    const v = parseJson('{"__proto__":1}') as Record<string, Json>;
    expect(canonicalize(v)).toBe('{"__proto__":1}');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

const json: fc.Arbitrary<Json> = fc.letrec<{ v: Json }>((tie) => ({
  v: fc.oneof(
    { depthSize: "small" },
    fc.constant(null),
    fc.boolean(),
    fc.double({ noNaN: true, noDefaultInfinity: true }),
    fc.string({ unit: "binary" }).filter((s) => s.isWellFormed()),
    fc.array(tie("v"), { maxLength: 4 }),
    fc.dictionary(fc.string({ maxLength: 6 }).filter((s) => s.isWellFormed()), tie("v"), { maxKeys: 4 }),
  ),
})).v;

describe("canonical JSON properties", () => {
  it("canonical text parses back to something with the same canonical text", () => {
    fc.assert(fc.property(json, (v) => {
      const c = canonicalize(v);
      expect(canonicalize(parseJson(c))).toBe(c);
    }));
  });

  it("agrees with JSON.parse on what the text means", () => {
    fc.assert(fc.property(json, (v) => {
      const c = canonicalize(v);
      expect(parseJson(c)).toEqual(JSON.parse(c));
    }));
  });

  it("does not depend on key order", () => {
    fc.assert(fc.property(fc.dictionary(fc.string({ maxLength: 5 }).filter((s) => s.isWellFormed()), fc.integer(), { minKeys: 2 }), (d) => {
      const reversed = Object.fromEntries(Object.entries(d).reverse());
      expect(canonicalize(reversed)).toBe(canonicalize(d));
    }));
  });
});

describe("base64url", () => {
  it("round trips and has one spelling per value", () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 100 }), (b) => {
      const t = toB64u(b);
      expect([...fromB64u(t)]).toEqual([...b]);
      expect(t).not.toMatch(/[=+/]/);
    }));
  });

  it("accepts the canonical spelling of a single byte", () => {
    expect(fromB64u("AQ")).toEqual(new Uint8Array([1]));
  });

  it.each(["AB==", "A", "AB+/", "AR", "A B"])("refuses %j", (t) => {
    expect(() => fromB64u(t)).toThrow();
  });
});
