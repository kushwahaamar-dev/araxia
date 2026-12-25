import { request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { startLocal, type LocalSession } from "../src/local.js";
import { pageBytes } from "../src/page.js";

let PORT = 0;
const TOKEN = "t".repeat(32);
let session: LocalSession | undefined;

async function start() {
  session = await startLocal({ port: 0, token: TOKEN, message: { type: "ask" }, timeoutMs: 30_000 });
  PORT = session.port;
}
afterEach(() => session?.close());

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  bytes: Buffer;
}

/** fetch will not send a made-up Host header, and these tests need to. */
const call = (path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<Res> =>
  new Promise((resolve, reject) => {
    const req = request({ agent: false, host: "127.0.0.1", port: PORT, path, method: init.method ?? "GET", headers: { host: `localhost:${PORT}`, ...init.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, bytes: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end(init.body);
  });

describe("the localhost page server", () => {
  it("serves exactly the page bytes with a content security policy inside the page", async () => {
    await start();
    const res = await call("/approve");
    expect(res.status).toBe(200);
    expect(res.bytes.equals(pageBytes())).toBe(true);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect((await call("/pair")).status).toBe(200);
  });

  it("answers only requests with the right Host header, which stops DNS rebinding", async () => {
    await start();
    for (const host of ["evil.example", `localhost.evil.example:${PORT}`, `127.0.0.1:${PORT}`, "localhost", `localhost:${PORT + 1}`]) {
      expect((await call("/approve", { headers: { host } })).status).toBe(421);
      expect((await call("/local/ask", { headers: { host, "x-araxia-token": TOKEN } })).status).toBe(421);
    }
  });

  it("gives the question only to a caller with the token", async () => {
    await start();
    expect((await call("/local/ask")).status).toBe(403);
    expect((await call("/local/ask", { headers: { "x-araxia-token": "wrong" } })).status).toBe(403);
    expect((await call("/local/ask", { headers: { "x-araxia-token": TOKEN } })).status).toBe(200);
  });

  it("refuses requests the browser marks as coming from another site", async () => {
    await start();
    expect((await call("/local/ask", { headers: { "x-araxia-token": TOKEN, "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await call("/local/ask", { headers: { "x-araxia-token": TOKEN, "sec-fetch-site": "same-site" } })).status).toBe(403);
  });

  it("takes an answer only from the page's own origin, as JSON, once", async () => {
    await start();
    const body = JSON.stringify({ type: "refuse", note: "" });
    const origin = `http://localhost:${PORT}`;
    const base = { "x-araxia-token": TOKEN, "content-type": "application/json" };
    expect((await call("/local/reply", { method: "POST", body, headers: base })).status).toBe(403);
    expect((await call("/local/reply", { method: "POST", body, headers: { ...base, origin: "https://evil.example" } })).status).toBe(403);
    expect((await call("/local/reply", { method: "POST", body, headers: { ...base, origin: "null" } })).status).toBe(403);
    expect((await call("/local/reply", { method: "POST", body, headers: { ...base, origin, "content-type": "text/plain" } })).status).toBe(415);
    expect((await call("/local/reply", { method: "POST", body: "x".repeat(100_000), headers: { ...base, origin } })).status).toBe(413);
    expect((await call("/local/reply", { method: "POST", body: "{not json", headers: { ...base, origin } })).status).toBe(400);
    expect((await call("/local/reply", { method: "POST", body, headers: { ...base, origin } })).status).toBe(204);
    expect(await session!.reply).toEqual({ type: "refuse", note: "" });
    expect((await call("/local/reply", { method: "POST", body, headers: { ...base, origin } })).status).toBe(409);
    expect((await call("/local/ask", { headers: { "x-araxia-token": TOKEN } })).status).toBe(410);
  });

  it("reports a busy port in a sentence", async () => {
    await start();
    await expect(startLocal({ port: PORT, token: TOKEN, message: {}, timeoutMs: 1000 })).rejects.toThrow(/in use by something else/);
  });

  it("gives up with null when nobody answers", async () => {
    const s = await startLocal({ port: 0, token: TOKEN, message: {}, timeoutMs: 100 });
    expect(await s.reply).toBeNull();
    s.close();
  });
});
