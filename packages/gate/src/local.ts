import { timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { pageBytes } from "./page.js";
import { StateError } from "./state.js";

export interface LocalSession {
  /** The port it listens on, which differs from the one asked for when that was 0. */
  port: number;
  /** Resolves with the page's reply, or null when the time runs out. */
  reply: Promise<unknown>;
  close(): void;
}

const MAX_BODY = 64 * 1024;

function same(a: string | undefined, b: string): boolean {
  if (a === undefined || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function send(res: ServerResponse, status: number, body = "", type = "text/plain; charset=utf-8"): void {
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
    "content-security-policy": "frame-ancestors 'none'",
  });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function inUse(e: NodeJS.ErrnoException, port: number): Error {
  return e.code === "EADDRINUSE" ? new StateError(`Port ${port} is in use by something else, so the approval page cannot start. Change "port" in config.json.`) : e;
}

/**
 * Serves the approval page and exactly one question on localhost. Requests must carry the right Host header
 * (which stops DNS rebinding), the secret token (which stops other sites from calling in), and, when they
 * change anything, the page's own Origin.
 */
export async function startLocal(opts: { port: number; token: string; message: unknown; timeoutMs: number }): Promise<LocalSession> {
  let host = "";
  let origin = "";
  let done: (v: unknown) => void = () => undefined;
  let answered = false;
  const reply = new Promise<unknown>((resolve) => (done = resolve));

  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    void (async () => {
      if (req.headers.host !== host) return send(res, 421, "Wrong host.");
      const url = new URL(req.url ?? "/", `http://${host}`);
      if (req.method === "GET" && (url.pathname === "/approve" || url.pathname === "/pair")) {
        return send(res, 200, pageBytes().toString("utf8"), "text/html; charset=utf-8");
      }
      const site = req.headers["sec-fetch-site"];
      if (site !== undefined && site !== "same-origin") return send(res, 403, "Cross-site request.");
      if (!same(req.headers["x-araxia-token"] as string | undefined, opts.token)) return send(res, 403, "Wrong token.");
      if (req.method === "GET" && url.pathname === "/local/ask") {
        return answered ? send(res, 410, "Already answered.") : send(res, 200, JSON.stringify(opts.message), "application/json");
      }
      if (req.method === "POST" && url.pathname === "/local/reply") {
        if (req.headers.origin !== origin) return send(res, 403, "Wrong origin.");
        if (!String(req.headers["content-type"]).startsWith("application/json")) return send(res, 415, "Expected JSON.");
        if (answered) return send(res, 409, "Already answered.");
        const body = await readBody(req);
        if (body === null) return send(res, 413, "Too large.");
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          return send(res, 400, "Not JSON.");
        }
        answered = true;
        send(res, 204);
        return done(parsed);
      }
      send(res, 404, "Not found.");
    })().catch(() => send(res, 500, "Error."));
  };

  // A browser given "localhost" may try ::1 first, so another program on that address could answer in this one's place.
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) => reject(inUse(e, opts.port)));
    server.listen(opts.port, "127.0.0.1", resolve);
  });
  const port = (server.address() as AddressInfo).port;
  const server6 = createServer(handler);
  try {
    await new Promise<void>((resolve, reject) => {
      server6.once("error", reject);
      server6.listen(port, "::1", resolve);
    });
  } catch (e) {
    // a machine with no IPv6 has nothing to answer there
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "EADDRNOTAVAIL" && code !== "EAFNOSUPPORT") {
      server.close();
      throw inUse(e as NodeJS.ErrnoException, port);
    }
  }
  host = `localhost:${port}`;
  origin = `http://${host}`;
  const timer = setTimeout(() => done(null), opts.timeoutMs);
  return {
    port,
    reply,
    close() {
      clearTimeout(timer);
      for (const s of [server, server6]) {
        s.closeAllConnections();
        s.close();
      }
    },
  };
}
