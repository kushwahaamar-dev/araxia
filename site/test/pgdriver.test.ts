import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { createServer } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { postgresStore } from "../server/pgstore.js";
import type { Store } from "../server/store.js";

// The same SQL again, through the real pg driver and a pool of connections over a socket,
// so that parameter types and result types are the driver's and not PGlite's own.
/** A free port, so a server from another session on a fixed one cannot fail this test. */
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
let PORT = 0;
let server: PGLiteSocketServer;
let pool: pg.Pool;
let store: Store;

beforeAll(async () => {
  PORT = await freePort();
  const db = await PGlite.create();
  server = new PGLiteSocketServer({ db, port: PORT, host: "127.0.0.1", maxConnections: 8 });
  await server.start();
  pool = new pg.Pool({ connectionString: `postgres://postgres:postgres@127.0.0.1:${PORT}/postgres`, max: 8 });
  store = await postgresStore(pool);
});

afterAll(async () => {
  await pool.end();
  await server.stop();
});

describe("the Postgres store through the pg driver", () => {
  it("gives a claim to one of twenty callers on separate connections", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => store.claim("driver-claim", String(i), 60_000)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("counts fifty simultaneous increments exactly", async () => {
    const counts = await Promise.all(Array.from({ length: 50 }, () => store.incr("driver-count", 60_000)));
    expect([...counts].sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it("reads back what it wrote and forgets after the time to live", async () => {
    await store.set("driver-set", "hello", 150);
    expect(await store.get("driver-set")).toBe("hello");
    await new Promise((r) => setTimeout(r, 250));
    expect(await store.get("driver-set")).toBeNull();
  });
});
