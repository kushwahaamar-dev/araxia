import { describe, expect, it } from "vitest";
import { restMs } from "../src/pace.js";

describe("resting between questions to the mailbox", () => {
  it("does not rest after a server that held the question open", () => {
    expect(restMs({ tookMs: 25_000, sinceStartMs: 25_000 })).toBe(0);
  });

  it("asks about a hundred times in the five minutes a question lives, when every answer comes at once", () => {
    let t = 0;
    let asked = 0;
    while (t < 300_000) {
      asked++;
      t += 100 + restMs({ tookMs: 100, sinceStartMs: t });
    }
    expect(asked).toBeGreaterThan(60);
    expect(asked).toBeLessThan(120);
  });

  it("backs off after a failure, also one that took long, and further when told there were too many", () => {
    expect(restMs({ tookMs: 40, sinceStartMs: 0, failed: true })).toBe(3_000);
    expect(restMs({ tookMs: 30_000, sinceStartMs: 0, failed: true })).toBe(3_000);
    expect(restMs({ tookMs: 40, sinceStartMs: 0, failed: true, tooMany: true })).toBe(20_000);
  });
});
