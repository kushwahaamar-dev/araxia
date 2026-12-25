import { fromUtf8, open, openMailbox, seal, secretFromFragment, utf8, type Mailbox } from "@araxia/core";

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
  };
}

/** The mailbox: messages for the phone use even numbers, replies use the odd number after. */
export async function mailboxTransport(secretText: string, first: number): Promise<Transport> {
  const box: Mailbox = await openMailbox(secretFromFragment(secretText));
  let n = first - (first % 2);
  const url = (k: number, query = ""): string => `/api/box/${box.id}/${k}${query}`;
  return {
    kind: "phone",
    id: box.id,
    async next() {
      for (;;) {
        const res = await fetch(url(n, "?wait=25"), { cache: "no-store" });
        if (res.status === 200) {
          const body = new Uint8Array(await res.arrayBuffer());
          return JSON.parse(fromUtf8(await open(box, "to-phone", n, body))) as ToPage;
        }
        if (res.status === 204 || res.status === 404) continue;
        await new Promise((r) => setTimeout(r, 2000));
      }
    },
    async send(msg) {
      const sealed = await seal(box, "to-gate", n + 1, utf8(JSON.stringify(msg)));
      const res = await fetch(url(n + 1), { method: "PUT", body: sealed, headers: { "content-type": "application/octet-stream" } });
      if (!res.ok && res.status !== 409) throw new Gone("The mailbox did not accept the answer.");
      n += 2;
    },
  };
}

export { Gone };
