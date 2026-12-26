/** Client for the mailbox: PUT /api/box/:id/:n (create only) and GET /api/box/:id/:n?wait=25. */
export const MAX_MESSAGE = 32 * 1024;

export interface BoxClient {
  put(id: string, n: number, body: Uint8Array): Promise<void>;
  /** Null when nothing arrived before the wait ended. */
  get(id: string, n: number, waitSeconds: number): Promise<Uint8Array | null>;
}

export class BoxError extends Error {}

/** The mailbox could not answer just now. Asking again later can work. */
export class BoxBusy extends BoxError {
  constructor(readonly status: number) {
    super(`the mailbox answered HTTP ${status}`);
  }
}

export function httpBox(site: string): BoxClient {
  const base = site.replace(/\/+$/, "");
  const url = (id: string, n: number): string => `${base}/api/box/${encodeURIComponent(id)}/${n}`;
  return {
    async put(id, n, body) {
      if (body.length > MAX_MESSAGE) throw new BoxError("the message is larger than the mailbox allows");
      const res = await fetch(url(id, n), { method: "PUT", body: body as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/octet-stream" }, signal: AbortSignal.timeout(15_000) });
      if (res.status === 409) throw new BoxError("the mailbox already holds a message with this number");
      if (!res.ok) throw new BoxError(`the mailbox refused the message (HTTP ${res.status})`);
    },
    async get(id, n, waitSeconds) {
      const res = await fetch(`${url(id, n)}?wait=${waitSeconds}`, { signal: AbortSignal.timeout((waitSeconds + 10) * 1000) });
      if (res.status === 204 || res.status === 404) return null;
      if (res.status === 429 || res.status >= 500) throw new BoxBusy(res.status);
      if (!res.ok) throw new BoxError(`the mailbox answered HTTP ${res.status}`);
      const declared = Number(res.headers.get("content-length") ?? 0);
      if (declared > MAX_MESSAGE + 64) throw new BoxError("the mailbox sent a message that is too large");
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > MAX_MESSAGE + 64) throw new BoxError("the mailbox sent a message that is too large");
      return bytes;
    },
  };
}
