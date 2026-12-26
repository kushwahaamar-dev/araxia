import { describe, expect, it } from "vitest";
import { getMessage, putMessage } from "../server/mailbox.js";
import { startVisit as start } from "../server/till.js";
import { clock, ctxFor, jsonOf, makeStore, post, type StoreKind } from "./helpers.js";

const ID = "AAAAAAAAAAAAAAAAAAAAAA";
const url = (n: number, id = ID, query = ""): string => `https://araxia.test/api/box/${id}/${n}${query}`;
const put = (n: number, body: Uint8Array, ip = "198.51.100.1", id = ID): Request =>
  new Request(url(n, id), { method: "PUT", body: body as unknown as BodyInit, headers: { "x-real-ip": ip } });
const get = (n: number, ip = "198.51.100.1", query = ""): Request => new Request(url(n, ID, query), { headers: { "x-real-ip": ip } });
const sealed = (n = 40): Uint8Array => crypto.getRandomValues(new Uint8Array(n));
const nap = (): Promise<void> => Promise.resolve();

describe.each<StoreKind>(["memory", "postgres"])("mailbox (%s)", (kind) => {
  it("holds a message byte for byte, once per number", async () => {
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

  it("answers a waiting reader as soon as the message arrives", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore(kind, c), c);
    const msg = sealed();
    let polls = 0;
    const sleep = async (): Promise<void> => {
      if (++polls === 3) await putMessage(put(4, msg), ctx);
    };
    const got = await getMessage(get(4, "198.51.100.1", "?wait=25"), ctx, sleep);
    expect(got.status).toBe(200);
    expect(polls).toBe(3);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(msg);
  });

  it("gives up with 204 when nothing arrives in the wait", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore(kind, c), c);
    const res = await getMessage(get(5, "198.51.100.1", "?wait=1"), ctx, () => new Promise((r) => setTimeout(r, 450)));
    expect(res.status).toBe(204);
  });

  it("answers at once when the server is not allowed to hold questions open, as on Vercel", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore(kind, c), c, { holdMs: 0 });
    let naps = 0;
    const res = await getMessage(get(5, "198.51.100.1", "?wait=25"), ctx, () => Promise.resolve(void naps++));
    expect(res.status).toBe(204);
    expect(naps).toBe(0);
  });

  it("forgets after an hour", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore(kind, c), c);
    await putMessage(put(0, sealed()), ctx);
    c.t += 3_600_000;
    expect((await getMessage(get(0), ctx, nap)).status).toBe(204);
  });

  it("refuses bad addresses and oversized or tiny messages", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore(kind, c), c);
    expect((await putMessage(put(0, sealed(), "198.51.100.1", "short"), ctx)).status).toBe(400);
    expect((await putMessage(new Request(`https://araxia.test/api/box/${ID}/abc`, { method: "PUT", body: sealed() as unknown as BodyInit }), ctx)).status).toBe(400);
    expect((await putMessage(put(2, sealed(32 * 1024 + 1)), ctx)).status).toBe(413);
    expect((await putMessage(put(3, sealed(10)), ctx)).status).toBe(400);
    expect((await putMessage(put(6, sealed(32 * 1024)), ctx)).status).toBe(201);
  });

  it("accepts the address as a query too, which is what a Vercel rewrite gives it", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore(kind, c), c);
    const q = new Request(`https://araxia.test/api/box?id=${ID}&n=7`, { method: "PUT", body: sealed() as unknown as BodyInit });
    expect((await putMessage(q, ctx)).status).toBe(201);
    expect((await getMessage(get(7), ctx)).status).toBe(200);
  });

  it("limits one address without a login, then lets it back in the next minute", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore(kind, c), c);
    const codes: number[] = [];
    for (let i = 0; i < 65; i++) codes.push((await putMessage(put(i, sealed(), "198.51.100.9"), ctx)).status);
    expect(codes.filter((s) => s === 429).length).toBe(5);
    expect((await putMessage(put(100, sealed(), "198.51.100.10"), ctx)).status).toBe(201);
    c.t += 60_000;
    expect((await putMessage(put(101, sealed(), "198.51.100.9"), ctx)).status).toBe(201);
  });

  it("lets one address leave 400 messages in an hour, because each is kept that long", async () => {
    const c = clock();
    const ctx = ctxFor(await makeStore(kind, c), c);
    let kept = 0;
    for (let i = 0; i < 480; i++) {
      if (i % 60 === 0) c.t += 60_000;
      if ((await putMessage(put(i, sealed(28), "198.51.100.9"), ctx)).status === 201) kept++;
    }
    expect(kept).toBe(400);
    c.t += 3_600_000;
    expect((await putMessage(put(999, sealed(), "198.51.100.9"), ctx)).status).toBe(201);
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
