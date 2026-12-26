import { fromUtf8, open, openMailbox, seal, secretFromFragment, utf8, type Mailbox } from "@araxia/core";
import { QUIET_MS, restMs } from "../src/pace.js";

/** What the gate sends to the page. */
export type ToPage =
  | { type: "ask"; action: unknown; credentialId: string; executor: string }
  | { type: "enroll"; challenge: string; userId: string; userName: string; executor: string };

/** What the page sends back. */
export type FromPage =
  | { type: "answer"; response: { credentialId: string; authenticatorData: string; clientDataJSON: string; signature: string } }
  | { type: "refuse"; note: string }
  | { type: "enrolled"; registration: unknown }
  | { type: "error"; message: string };

export interface Transport {
  /** Which kind of channel this is; the phone page checks the executor id, the laptop page does not need to. */
  kind: "local" | "phone";
  /** Stable name for what this page remembers between visits. */
  id: string;
  next(): Promise<ToPage>;
  send(msg: FromPage): Promise<void>;
  /** Moves past the current question without answering it, because it ran out. */
  skip(): void;
}

class Gone extends Error {}

export function localTransport(token: string): Transport {
  const headers = { "x-araxia-token": token };
  return {
    kind: "local",
    id: "local",
    async next() {
      for (;;) {
        const res = await fetch("/local/ask", { headers, cache: "no-store" });
        if (res.status === 200) return (await res.json()) as ToPage;
        if (res.status === 204) {
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        throw new Gone(res.status === 403 ? "This link is not the one the gate printed." : "The gate is no longer waiting for an answer.");
      }
    },
    async send(msg) {
      const res = await fetch("/local/reply", { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(msg) });
      if (!res.ok) throw new Gone("The gate did not accept the answer.");
    },
    skip: () => undefined,
  };
}

/** Rests, but not past the moment someone comes back to the page. */
function rest(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", back);
      resolve();
    };
    const back = (): void => {
      if (!document.hidden) done();
    };
    const timer = window.setTimeout(done, ms);
    document.addEventListener("visibilitychange", back);
  });
}

/**
 * The mailbox: messages for the phone use even numbers, replies use the odd number after.
 * After ten quiet minutes the page calls quiet() and waits for it, so a forgotten tab stops asking.
 */
export async function mailboxTransport(secretText: string, first: number, quiet: () => Promise<void>): Promise<Transport> {
  const box: Mailbox = await openMailbox(secretFromFragment(secretText));
  // Where this page got to before it was reloaded or opened again from an old link.
  const place = `araxia.next.${box.id}`;
  let n = Math.max(first - (first % 2), Number(localStorage.getItem(place) ?? 0));
  const onward = (): void => {
    n += 2;
    localStorage.setItem(place, String(n));
  };
  const url = (k: number, query = ""): string => `/api/box/${box.id}/${k}${query}`;
  return {
    kind: "phone",
    id: box.id,
    async next() {
      let started = Date.now();
      for (;;) {
        if (Date.now() - started > QUIET_MS) {
          await quiet();
          started = Date.now();
        }
        const asked = Date.now();
        let status = 0;
        let body: Uint8Array<ArrayBuffer> | null = null;
        try {
          const res = await fetch(url(n, "?wait=25"), { cache: "no-store" });
          status = res.status;
          if (status === 200) body = new Uint8Array(await res.arrayBuffer());
        } catch {
          // a phone that slept or changed networks drops the request; the question is still in the mailbox
        }
        if (body) return JSON.parse(fromUtf8(await open(box, "to-phone", n, body))) as ToPage;
        const now = Date.now();
        await rest(restMs({ tookMs: now - asked, sinceStartMs: now - started, failed: status !== 204 && status !== 404, tooMany: status === 429 }));
      }
    },
    async send(msg) {
      const sealed = await seal(box, "to-gate", n + 1, utf8(JSON.stringify(msg)));
      const res = await fetch(url(n + 1), { method: "PUT", body: sealed, headers: { "content-type": "application/octet-stream" } });
      if (!res.ok && res.status !== 409) throw new Gone("The mailbox did not accept the answer.");
      onward();
    },
    skip: onward,
  };
}

export { Gone };
