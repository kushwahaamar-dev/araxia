// Serves public/ and the same handlers Vercel runs. For tests and for self-hosting.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import * as box from "./entries/box.js";
import * as tillOrder from "./entries/till/order.js";
import * as tillPay from "./entries/till/pay.js";
import * as tillPin from "./entries/till/pin.js";
import * as tillStart from "./entries/till/start.js";

type Handlers = Partial<Record<string, (r: Request) => Promise<Response>>>;
const routes: Record<string, Handlers> = {
  "/api/till/start": { ...tillStart },
  "/api/till/pin": { ...tillPin },
  "/api/till/order": { ...tillOrder },
  "/api/till/pay": { ...tillPay },
};

const root = fileURLToPath(new URL("./public", import.meta.url));
const config = JSON.parse(await readFile(fileURLToPath(new URL("./vercel.json", import.meta.url)), "utf8")) as {
  headers: { source: string; headers: { key: string; value: string }[] }[];
};
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".jsonl": "application/x-ndjson",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
};

async function body(req: IncomingMessage): Promise<Buffer | undefined> {
  if (req.method === "GET" || req.method === "HEAD") return undefined;
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const headers: Record<string, string> = {};
  for (const rule of config.headers) if (new RegExp(`^${rule.source}$`).test(url.pathname)) for (const h of rule.headers) headers[h.key] = h.value;

  const route = url.pathname.startsWith("/api/box/") ? { ...box } : routes[url.pathname];
  if (route) {
    const handler = route[req.method ?? "GET"];
    if (!handler) {
      res.writeHead(405, headers).end();
      return;
    }
    const init = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && k !== "x-real-ip") init.set(k, v);
    init.set("x-real-ip", req.socket.remoteAddress ?? "unknown");
    const data = await body(req);
    const request = new Request(url, { method: req.method ?? "GET", headers: init, ...(data ? { body: new Uint8Array(data) } : {}) });
    const response = await handler(request);
    response.headers.forEach((v, k) => (headers[k] = v));
    res.writeHead(response.status, headers).end(Buffer.from(await response.arrayBuffer()));
    return;
  }

  let path = normalize(url.pathname).replace(/^(\.\.[/\\])+/, "");
  if (path.endsWith("/")) path += "index";
  if (!extname(path)) path += ".html";
  try {
    const file = await readFile(join(root, path));
    res.writeHead(200, { ...headers, "content-type": types[extname(path)] ?? "application/octet-stream", "cache-control": "no-cache" }).end(file);
  } catch {
    res.writeHead(404, { ...headers, "content-type": "text/plain" }).end("Not found");
  }
}

const port = Number(process.env.PORT ?? 42030);
createServer((req, res) => {
  serve(req, res).catch(() => res.writeHead(500).end("error"));
}).listen(port, "127.0.0.1", () => console.log(`araxia site on http://127.0.0.1:${port}`));
