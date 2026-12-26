import pg from "pg";
import { fail, type Ctx } from "./http.js";
import { postgresStore } from "./pgstore.js";
import { MemoryStore, type Store } from "./store.js";

let cached: Promise<Ctx> | undefined;

async function openStore(): Promise<Store> {
  const url = process.env.DATABASE_URL;
  if (!url) return new MemoryStore();
  const pool = new pg.Pool({ connectionString: url, max: 3, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 });
  // A database that goes to sleep closes its idle connections. Without a listener that would end the process.
  pool.on("error", (e) => console.error("database connection lost:", e.message));
  try {
    return await postgresStore(pool);
  } catch (e) {
    await pool.end().catch(() => undefined);
    throw e;
  }
}

/**
 * Built once per process. Without DATABASE_URL the state lives in this process only,
 * which is right for tests and a single self-hosted server and wrong for serverless.
 */
export function context(): Promise<Ctx> {
  if (cached) return cached;
  const opening = openStore().then((store) => ({
    store,
    now: Date.now,
    origins: (process.env.ARAXIA_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    tillId: process.env.ARAXIA_TILL_ID ?? "araxia-demo-till",
    approvalMs: Number(process.env.ARAXIA_APPROVAL_SECONDS ?? 60) * 1000,
    // Vercel charges for every second a request is held open, so there the readers come back instead
    holdMs: Number(process.env.ARAXIA_HOLD_SECONDS ?? (process.env.VERCEL ? 0 : 25)) * 1000,
  }));
  cached = opening;
  // a failed start is not kept, so the next request tries again
  opening.catch(() => {
    if (cached === opening) cached = undefined;
  });
  return opening;
}

/** What every function runs: the handler with the shared state, or a plain sentence when the database cannot be reached. */
export async function serve(request: Request, handler: (request: Request, ctx: Ctx) => Promise<Response>): Promise<Response> {
  let ctx: Ctx;
  try {
    ctx = await context();
  } catch (e) {
    console.error("no database:", e instanceof Error ? e.message : "unknown error");
    return fail(503, "The database behind this site is not answering. Try again in a minute.");
  }
  return handler(request, ctx);
}
