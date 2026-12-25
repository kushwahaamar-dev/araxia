import { describe, expect, it } from "vitest";
import { getMessage, putMessage } from "../server/mailbox.js";
import { startVisit as start } from "../server/till.js";
import { clock, ctxFor, jsonOf, makeStore, post, type StoreKind } from "./helpers.js";

const ID = "AAAAAAAAAAAAAAAAAAAAAA";
const url = (seq: number, dir = "to-phone", id = ID): string => `https://araxia.test/api/mailbox?id=${id}&dir=${dir}&seq=${seq}`;
const put = (seq: number, body: Uint8Array, ip = "198.51.100.1", dir = "to-phone"): Request =>
  new Request(url(seq, dir), { method: "PUT", body: body as unknown as BodyInit, headers: { "x-real-ip": ip } });
const get = (seq: number, ip = "198.51.100.1"): Request => new Request(url(seq), { headers: { "x-real-ip": ip } });
const sealed = (n = 40): Uint8Array => crypto.getRandomValues(new Uint8Array(n));

describe.each<StoreKind>(["memory", "postgres"])("mailbox (%s)", (kind) => {
  it("holds a message byte for byte, once per slot", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore(kind, c), c);
    const msg = sealed();
    expect((await putMessage(put(0, msg), ctx)).status).toBe(201);
    expect((await putMessage(put(0, sealed()), ctx)).status).toBe(409);
    const got = await getMessage(get(0), ctx);
    expect(got.status).toBe(200);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(msg);
    expect((await getMessage(get(1), ctx)).status).toBe(204);
  });

  it("keeps the two directions apart and forgets after an hour", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore(kind, c), c);
    await putMessage(put(0, sealed(), "198.51.100.1", "to-gate"), ctx);
    expect((await getMessage(get(0), ctx)).status).toBe(204);
    c.t += 3_600_000;
    const other = new Request(url(0, "to-gate"), { headers: { "x-real-ip": "198.51.100.1" } });
    expect((await getMessage(other, ctx)).status).toBe(204);
  });

  it("refuses bad addresses and oversized or tiny messages", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore(kind, c), c);
    expect((await putMessage(new Request(url(0, "to-phone", "short"), { method: "PUT", body: sealed() as unknown as BodyInit }), ctx)).status).toBe(400);
    expect((await putMessage(new Request(url(64), { method: "PUT", body: sealed() as unknown as BodyInit }), ctx)).status).toBe(400);
    expect((await putMessage(put(2, sealed(8193)), ctx)).status).toBe(413);
    expect((await putMessage(put(3, sealed(10)), ctx)).status).toBe(400);
  });

  it("limits one address without a login, then lets it back in the next minute", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore(kind, c), c);
    const codes: number[] = [];
    for (let i = 0; i < 125; i++) codes.push((await putMessage(put(i % 60, sealed(), "198.51.100.9"), ctx)).status);
    expect(codes.filter((s) => s === 429).length).toBe(5);
    expect((await putMessage(put(5, sealed(), "198.51.100.10"), ctx)).status).not.toBe(429);
    c.t += 60_000;
    expect((await putMessage(put(6, sealed(), "198.51.100.9"), ctx)).status).not.toBe(429);
  });
});

describe("till limits", () => {
  it("stops one address after twenty visits an hour and everybody after the shared ceiling", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore("memory", c), c);
    const codes: number[] = [];
    for (let i = 0; i < 22; i++) codes.push((await start(post("/api/till/start", {}, { "x-real-ip": "198.51.100.20" }), ctx)).status);
    expect(codes.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(codes.slice(20)).toEqual([429, 429]);
    const body = await jsonOf(await start(post("/api/till/start", {}, { "x-real-ip": "198.51.100.20" }), ctx));
    expect(body.error).toMatch(/Too many/);

    for (let i = 0; i < 3000; i++) await ctx.store.incr(`rl/till-start/all/${Math.floor(c.now() / 3_600_000)}`, 3_600_000);
    const crowded = await start(post("/api/till/start", {}, { "x-real-ip": "198.51.100.77" }), ctx);
    expect(crowded.status).toBe(429);
    expect((await jsonOf(crowded)).error).toMatch(/busy/);
  });

  it("serves only its own origin", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore("memory", c), c);
    const elsewhere = await start(post("/api/till/start", {}, { origin: "https://evil.example" }), ctx);
    expect(elsewhere.status).toBe(403);
    const none = new Request("https://araxia.test/api/till/start", { method: "POST", headers: { "x-forwarded-host": "araxia.test" } });
    expect((await start(none, ctx)).status).toBe(400);
  });
});
