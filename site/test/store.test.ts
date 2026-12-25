import { afterEach, describe, expect, it } from "vitest";
import { clock, makeStore, type StoreKind } from "./helpers.js";

describe.each<StoreKind>(["memory", "postgres"])("store contract (%s)", (kind) => {
  afterEach(() => undefined);

  it("gives a claim to exactly one of twenty simultaneous callers", async () => {
    const c = clock();
    const store = await makeStore(kind, c);
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => store.claim("k", String(i), 1000)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.get("k")).toBe(String(results.indexOf(true)));
  });

  it("lets a claim succeed again only after the old one has expired", async () => {
    const c = clock();
    const store = await makeStore(kind, c);
    expect(await store.claim("k", "a", 1000)).toBe(true);
    c.t += 999;
    expect(await store.claim("k", "b", 1000)).toBe(false);
    c.t += 1;
    expect(await store.get("k")).toBeNull();
    expect(await store.claim("k", "b", 1000)).toBe(true);
    expect(await store.get("k")).toBe("b");
  });

  it("counts every one of fifty simultaneous increments and restarts after the window", async () => {
    const c = clock();
    const store = await makeStore(kind, c);
    const counts = await Promise.all(Array.from({ length: 50 }, () => store.incr("n", 1000)));
    expect([...counts].sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    c.t += 1000;
    expect(await store.incr("n", 1000)).toBe(1);
  });

  it("overwrites on set and forgets after the time to live", async () => {
    const c = clock();
    const store = await makeStore(kind, c);
    await store.set("k", "a", 1000);
    await store.set("k", "b", 1000);
    expect(await store.get("k")).toBe("b");
    c.t += 1000;
    expect(await store.get("k")).toBeNull();
  });
});
