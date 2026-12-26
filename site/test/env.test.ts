import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { createServer } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { context, serve } from "../server/env.js";
import { json } from "../server/http.js";

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

const ask = (): Promise<Response> => serve(new Request("http://localhost/api/x"), async (_, ctx) => json(200, { n: await ctx.store.incr("env-test", 60_000) }));

describe("the shared database connection", () => {
  const before = process.env.DATABASE_URL;
  afterEach(() => {
    if (before === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = before;
    vi.restoreAllMocks();
  });

  it("answers plainly when the database is down, tries again on the next request, and survives the database closing its connections", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const port = await freePort();
    process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;

    const down = await ask();
    expect(down.status).toBe(503);
    expect(((await down.json()) as { error: string }).error).toMatch(/not answering/);

    const db = await PGlite.create();
    const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 4 });
    await server.start();
    expect(await (await ask()).json()).toEqual({ n: 1 });
    expect(await context()).toBe(await context());

    await server.stop();
    await vi.waitFor(() => expect(said.mock.calls.flat().join(" ")).toContain("database connection lost"));

    const back = new PGLiteSocketServer({ db, port, host: "127.0.0.1", maxConnections: 4 });
    await back.start();
    expect(await (await ask()).json()).toEqual({ n: 2 });
    await back.stop();
    await db.close();
  }, 20_000);
});
