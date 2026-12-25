import pg from "pg";
import type { Ctx } from "./http.js";
import { postgresStore } from "./pgstore.js";
import { MemoryStore, type Store } from "./store.js";

let cached: Promise<Ctx> | undefined;

async function openStore(): Promise<Store> {
  const url = process.env.DATABASE_URL;
  if (!url) return new MemoryStore();
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  return postgresStore(pool);
}

/**
 * Built once per process. Without DATABASE_URL the state lives in this process only,
 * which is right for tests and a single self-hosted server and wrong for serverless.
 */
export function context(): Promise<Ctx> {
  cached ??= openStore().then((store) => ({
    store,
    now: Date.now,
    origins: (process.env.ARAXIA_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    tillId: process.env.ARAXIA_TILL_ID ?? "araxia-demo-till",
    approvalMs: Number(process.env.ARAXIA_APPROVAL_SECONDS ?? 60) * 1000,
  }));
  return cached;
}
