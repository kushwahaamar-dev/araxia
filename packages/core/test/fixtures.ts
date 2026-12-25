import { challengeFor, encodeReceipt, toB64u, randomBytes, type Action, type JsonObject, type PayAction, type Receipt, type RequestAction, type RunAction } from "../src/index.js";
import { assertion, type Flaws, type SoftKey } from "./authenticator.js";

export const RP_IDS = ["araxia.test"];
export const ORIGINS = ["https://araxia.test"];
export const ASKED = "2026-12-25T10:00:00Z";
export const UNTIL = "2026-12-25T10:05:00Z";
export const NOW = Date.parse("2026-12-25T10:00:30Z");

const common = (nonce: string) => ({ v: 2 as const, for: "gate_local_1", nonce, asked: ASKED, until: UNTIL });
const nonce = (seed: number): string => toB64u(new Uint8Array(32).fill(seed));

export const pay = (seed = 1, over: Partial<PayAction> = {}): PayAction => ({
  ...common(nonce(seed)),
  kind: "pay",
  payee: "Maple Power",
  amount: "42.00",
  currency: "USD",
  memo: "December electricity",
  ...over,
});

export const run = (seed = 2): RunAction => ({
  ...common(nonce(seed)),
  kind: "run",
  argv: ["vercel", "deploy", "--prod"],
  cwd: "/home/dev/shop",
  commit: "0123456789abcdef0123456789abcdef01234567",
  dirty: ["src/app.ts"],
  script: "none",
  scriptSha256: "none",
});

export const request = (seed = 3): RequestAction => ({
  ...common(nonce(seed)),
  kind: "request",
  method: "POST",
  url: "https://api.example.com/v1/charges",
  headers: ["Authorization: Bearer {{SHOP_TOKEN}}", "Content-Type: application/json"],
  body: '{"amount":4200}',
  secrets: ["SHOP_TOKEN"],
});

export async function receiptFor(
  signer: SoftKey,
  action: Action,
  opts: { flaws?: Flaws; challengeOf?: Action; mutate?: (r: Receipt) => void } = {},
): Promise<Receipt> {
  const challenge = await challengeFor((opts.challengeOf ?? action) as unknown as JsonObject);
  const receipt: Receipt = { action: structuredClone(action) as unknown as JsonObject, response: await assertion(signer, challenge, opts.flaws) };
  opts.mutate?.(receipt);
  return receipt;
}

export const textOf = (r: Receipt): string => encodeReceipt(r);
export { randomBytes };
