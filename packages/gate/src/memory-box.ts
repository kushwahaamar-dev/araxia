import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { MAX_MESSAGE } from "./box.js";
import { pageBytes } from "./page.js";

export interface MemoryBox {
  /** Where it listens, as http://localhost:PORT. */
  url: string;
  close(): Promise<void>;
  /** For tests: what the server holds, to show it only sees sealed bytes. */
  held(): (readonly [string, Uint8Array])[];
  /** For tests: moves the clock the 15 minute expiry reads. */
  advance(ms: number): void;
  /** For tests: the next questions get a 500, a 429 or a dropped connection, in this order. */
  trouble(...kinds: (500 | 429 | "drop")[]): void;
  /** For tests: how many times someone asked for a message. */
  asked(): number;
}

const EXPIRY_MS = 15 * 60 * 1000;

/**
 * The mailbox and the approval page in memory, for tests and self-hosting.
 * Same interface as the site's: create-only PUT, long-poll GET, 32 kB, 15 minute expiry.
 * With holds: false a GET is answered at once, the way the hosted site does it.
 */
export async function startMemoryBox(port: number, opts: { holds?: boolean } = {}): Promise<MemoryBox> {
  const store = new Map<string, { body: Uint8Array; at: number }>();
  const waiters = new Map<string, (() => void)[]>();
  let skew = 0;
  let asked = 0;
  const troubles: (500 | 429 | "drop")[] = [];
  const now = (): number => Date.now() + skew;
  const live = (key: string): Uint8Array | null => {
    const m = store.get(key);
    if (m && now() - m.at > EXPIRY_MS) store.delete(key);
    return store.get(key)?.body ?? null;
  };

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost`);
    if (req.method === "GET" && (url.pathname === "/approve" || url.pathname === "/pair")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return void res.end(pageBytes());
    }
    const m = /^\/api\/box\/([A-Za-z0-9_-]{16,64})\/(\d{1,6})$/.exec(url.pathname);
    if (!m) {
      res.writeHead(404);
      return void res.end();
    }
    const key = `${m[1]}/${m[2]}`;
    if (req.method === "PUT") {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size <= MAX_MESSAGE) chunks.push(c);
      });
      req.on("end", () => {
        if (size > MAX_MESSAGE) return void res.writeHead(413).end();
        if (live(key) !== null) return void res.writeHead(409).end();
        store.set(key, { body: Buffer.concat(chunks), at: now() });
        for (const w of waiters.get(key) ?? []) w();
        waiters.delete(key);
        res.writeHead(201).end();
      });
      return;
    }
    if (req.method === "GET") {
      asked++;
      const bad = troubles.shift();
      if (bad === "drop") return void req.socket.destroy();
      if (bad !== undefined) return void res.writeHead(bad).end();
      const reply = (): void => {
        const body = live(key);
        if (body) res.writeHead(200, { "content-type": "application/octet-stream", "content-length": body.length }).end(body);
        else res.writeHead(204).end();
      };
      const wait = opts.holds === false ? 0 : Math.min(Number(url.searchParams.get("wait") ?? 0), 25);
      if (live(key) !== null || wait <= 0) return reply();
      const timer = setTimeout(reply, wait * 1000);
      waiters.set(key, [...(waiters.get(key) ?? []), () => (clearTimeout(timer), reply())]);
      req.on("close", () => clearTimeout(timer));
      return;
    }
    res.writeHead(405).end();
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    held: () => [...store].map(([k, v]) => [k, v.body] as const),
    advance: (ms) => void (skew += ms),
    trouble: (...kinds) => void troubles.push(...kinds),
    asked: () => asked,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
