import type { Clock, Store } from "./store.js";

/** What pg's Pool and PGlite both offer. */
export interface Sql {
  query(text: string, params: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

const SCHEMA = `create table if not exists kv (
  k text primary key,
  v text not null,
  exp bigint not null
)`;

export async function postgresStore(sql: Sql, now: Clock = Date.now): Promise<Store> {
  await sql.query(SCHEMA, []);
  const sweep = async (): Promise<void> => {
    if (Math.random() < 0.02) await sql.query("delete from kv where exp <= $1", [now()]);
  };
  return {
    async get(key) {
      const r = await sql.query("select v from kv where k = $1 and exp > $2", [key, now()]);
      return (r.rows[0]?.v as string | undefined) ?? null;
    },
    async set(key, value, ttlMs) {
      await sweep();
      await sql.query(
        "insert into kv (k, v, exp) values ($1, $2, $3) on conflict (k) do update set v = excluded.v, exp = excluded.exp",
        [key, value, now() + ttlMs],
      );
    },
    async claim(key, value, ttlMs) {
      await sweep();
      const t = now();
      const r = await sql.query(
        `insert into kv (k, v, exp) values ($1, $2, $3)
         on conflict (k) do update set v = excluded.v, exp = excluded.exp where kv.exp <= $4
         returning k`,
        [key, value, t + ttlMs, t],
      );
      return r.rows.length === 1;
    },
    async incr(key, ttlMs) {
      const t = now();
      const r = await sql.query(
        `insert into kv (k, v, exp) values ($1, '1', $2)
         on conflict (k) do update set
           v = case when kv.exp <= $3 then '1' else (kv.v::int + 1)::text end,
           exp = case when kv.exp <= $3 then excluded.exp else kv.exp end
         returning v`,
        [key, t + ttlMs, t],
      );
      return Number(r.rows[0]?.v);
    },
  };
}
