import { describe, expect, it } from "vitest";
import { markFrom } from "../client/lib/mark.js";

const sig = (seed: number): Uint8Array<ArrayBuffer> => new Uint8Array(70).map((_, i) => (i * 31 + seed) & 255);

describe("the mark", () => {
  it("is the same for the same signature", async () => {
    expect(await markFrom(sig(1))).toEqual(await markFrom(sig(1)));
  });

  it("differs when one byte of the signature differs", async () => {
    const a = await markFrom(sig(1));
    const other = sig(1);
    other[40] = other[40]! ^ 1;
    const b = await markFrom(other);
    expect(b.strokes[0]).not.toBe(a.strokes[0]);
    expect(b.id).not.toBe(a.id);
  });

  it("draws inside its 300 by 100 box", async () => {
    for (let s = 0; s < 40; s++) {
      const m = await markFrom(sig(s));
      const numbers = m.strokes.join(" ").match(/-?\d+(\.\d+)?/g)!.map(Number);
      for (let i = 0; i < numbers.length; i += 2) {
        expect(numbers[i]).toBeGreaterThanOrEqual(-10);
        expect(numbers[i]).toBeLessThanOrEqual(310);
      }
      expect(m.id).toMatch(/^[0-9a-f]{4} [0-9a-f]{4}$/);
    }
  });
});
