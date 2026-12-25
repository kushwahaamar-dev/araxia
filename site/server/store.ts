/**
 * The only state the site keeps. Every value expires. Records are written once;
 * the one operation that decides a race is claim, which is atomic in both stores.
 */
export interface Store {
  get(key: string): Promise<string | null>;
  /** Writes or overwrites. */
  set(key: string, value: string, ttlMs: number): Promise<void>;
  /** Writes only if the key is absent or expired. True for exactly one of any number of simultaneous callers. */
  claim(key: string, value: string, ttlMs: number): Promise<boolean>;
  /** Adds one to a counter that starts again after ttlMs, and returns the new count. */
  incr(key: string, ttlMs: number): Promise<number>;
}

export type Clock = () => number;

interface Entry {
  value: string;
  exp: number;
}

export class MemoryStore implements Store {
  private readonly rows = new Map<string, Entry>();

  constructor(private readonly now: Clock = Date.now) {}

  private live(key: string): Entry | undefined {
    const row = this.rows.get(key);
    if (row && row.exp <= this.now()) {
      this.rows.delete(key);
      return undefined;
    }
    return row;
  }

  private sweep(): void {
    if (this.rows.size < 5000) return;
    for (const key of this.rows.keys()) this.live(key);
  }

  get(key: string): Promise<string | null> {
    return Promise.resolve(this.live(key)?.value ?? null);
  }

  set(key: string, value: string, ttlMs: number): Promise<void> {
    this.sweep();
    this.rows.set(key, { value, exp: this.now() + ttlMs });
    return Promise.resolve();
  }

  claim(key: string, value: string, ttlMs: number): Promise<boolean> {
    if (this.live(key)) return Promise.resolve(false);
    this.sweep();
    this.rows.set(key, { value, exp: this.now() + ttlMs });
    return Promise.resolve(true);
  }

  incr(key: string, ttlMs: number): Promise<number> {
    const row = this.live(key);
    const count = row ? Number(row.value) + 1 : 1;
    this.rows.set(key, { value: String(count), exp: row ? row.exp : this.now() + ttlMs });
    return Promise.resolve(count);
  }
}
