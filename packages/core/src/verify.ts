import { actionProblems, parseTime, type Action } from "./action.js";
import { concat, fromB64u, sha256, toB64u, type Bytes } from "./bytes.js";
import { challengeFor } from "./challenge.js";
import { canonicalize, type JsonObject } from "./json.js";
import { decodeReceipt, type Receipt } from "./receipt.js";
import {
  matchesRpId,
  parseAuthenticatorData,
  parseClientData,
  rpIdHashes,
  verifySignature,
  type AuthData,
  type ClientData,
  type PinnedKey,
} from "./webauthn.js";

export const CHECK_IDS = [
  "format",
  "plain",
  "action",
  "credential",
  "authenticatorData",
  "clientData",
  "rpId",
  "origin",
  "type",
  "crossOrigin",
  "challenge",
  "userPresent",
  "userVerified",
  "signature",
  "time",
] as const;
export type CheckId = (typeof CHECK_IDS)[number];

export interface Check {
  id: CheckId;
  /** skip means the check could not run: an earlier one failed, or no expected action was given. */
  status: "pass" | "fail" | "skip";
  sentence: string;
}

export interface Verdict {
  /** True only when no check failed and the signature check passed. */
  ok: boolean;
  checks: Check[];
  /** The action as the receipt carries it, once it has passed the plain check. */
  action: Action | null;
}

export interface VerifyOptions {
  /** The action the verifier built itself and is about to carry out, or null to check the receipt on its own. */
  expected: Action | null;
  keys: readonly PinnedKey[];
  rpIds: readonly string[];
  origins: readonly string[];
  now: number | Date;
}

class Run {
  readonly checks = new Map<CheckId, Check>();
  set(id: CheckId, status: Check["status"], sentence: string): boolean {
    this.checks.set(id, { id, status, sentence });
    return status === "pass";
  }
  pass(id: CheckId, sentence: string): boolean {
    return this.set(id, "pass", sentence);
  }
  fail(id: CheckId, sentence: string): boolean {
    return this.set(id, "fail", sentence);
  }
  list(skipped: string): Check[] {
    return CHECK_IDS.map((id) => this.checks.get(id) ?? { id, status: "skip" as const, sentence: skipped });
  }
}

const message = (e: unknown): string => (e instanceof Error ? e.message : "unknown error");

/** Runs every check and reports each one. WebAuthn checks run in the order the gate applies them. */
export async function verify(receiptOrText: Receipt | string, opts: VerifyOptions): Promise<Verdict> {
  const run = new Run();
  let skipped = "Not checked, because the receipt could not be read.";
  const finish = (action: Action | null): Verdict => {
    const checks = run.list(skipped);
    return { ok: checks.every((c) => c.status !== "fail") && run.checks.get("signature")?.status === "pass", checks, action };
  };

  let receipt: Receipt;
  try {
    receipt = typeof receiptOrText === "string" ? decodeReceipt(receiptOrText) : receiptOrText;
    run.pass("format", "The receipt is one well-formed, canonical JSON document with an action and a response.");
  } catch (e) {
    run.fail("format", `The receipt cannot be read: ${message(e)}.`);
    return finish(null);
  }
  skipped = "Not checked, because an earlier check failed.";

  const problems = actionProblems(receipt.action);
  const plain = problems.length === 0;
  if (plain) run.pass("plain", "Every field of the action can be shown exactly as it is written.");
  else run.fail("plain", `The action cannot be shown plainly: ${problems.map((p) => p.sentence).join(" ")}`);
  const action = plain ? (receipt.action as unknown as Action) : null;

  const expectedJson = opts.expected as unknown as JsonObject | null;
  if (expectedJson === null) {
    run.set("action", "skip", "No expected action was given, so the receipt is checked on its own terms.");
  } else if (canonicalize(expectedJson) === canonicalize(receipt.action)) {
    run.pass("action", "The action in the receipt is the one this machine expected to carry out.");
  } else {
    run.fail("action", "The action in the receipt is not the action this machine expected to carry out.");
  }
  // The challenge is always rebuilt from the action we expect, never from what came back.
  const basis = expectedJson ?? receipt.action;

  const { response } = receipt;
  const key = opts.keys.find((k) => k.credentialId === response.credentialId);
  if (key) run.pass("credential", `The credential is one that was pinned (${key.alg}).`);
  else run.fail("credential", "The credential in the receipt is not one this machine has pinned.");

  let auth: AuthData | null = null;
  let authBytes: Bytes | null = null;
  try {
    authBytes = fromB64u(response.authenticatorData);
    auth = parseAuthenticatorData(authBytes);
    run.pass("authenticatorData", "The authenticator data is well formed.");
  } catch (e) {
    run.fail("authenticatorData", `The authenticator data cannot be read: ${message(e)}.`);
  }

  let clientBytes: Bytes | null = null;
  let client: ClientData | null = null;
  try {
    clientBytes = fromB64u(response.clientDataJSON);
    client = parseClientData(clientBytes);
    run.pass("clientData", "The browser's client data is well formed.");
  } catch (e) {
    run.fail("clientData", `The client data cannot be read: ${message(e)}.`);
  }

  if (auth) {
    const ok = matchesRpId(auth.rpIdHash, await rpIdHashes(opts.rpIds));
    if (ok) run.pass("rpId", "The key was used for a site this machine pinned.");
    else run.fail("rpId", `The key was used for a different site than the pinned ones (${opts.rpIds.join(", ")}).`);
    if (auth.userPresent) run.pass("userPresent", "A person was present at the authenticator.");
    else run.fail("userPresent", "The authenticator did not report that a person was present.");
    if (auth.userVerified) run.pass("userVerified", "The authenticator verified the person with a fingerprint, face or PIN.");
    else run.fail("userVerified", "The authenticator did not verify the person with a fingerprint, face or PIN.");
  }

  if (client) {
    if (opts.origins.includes(client.origin)) run.pass("origin", `The page that asked was ${client.origin}, which was pinned.`);
    else run.fail("origin", `The page that asked was ${client.origin}, which is not one of the pinned origins.`);
    if (client.type === "webauthn.get") run.pass("type", "The browser reports a sign-in request, not a registration.");
    else run.fail("type", `The browser reports "${client.type}" where a sign-in request (webauthn.get) is needed.`);
    if (client.crossOrigin) run.fail("crossOrigin", "The request came from inside a frame on another site.");
    else run.pass("crossOrigin", "The request did not come from a frame on another site.");
    const want = toB64u(await challengeFor(basis));
    if (client.challenge === want) run.pass("challenge", "The challenge is the hash of this action.");
    else run.fail("challenge", "The challenge is the hash of some other action.");
  }

  if (key && authBytes && clientBytes) {
    try {
      const signed = concat(authBytes, await sha256(clientBytes));
      await verifySignature(key, signed, fromB64u(response.signature));
      run.pass("signature", `The signature is valid for the pinned key, over exactly this authenticator data and client data.`);
    } catch (e) {
      run.fail("signature", `The signature is not valid for the pinned key: ${message(e)}.`);
    }
  }

  const asked = typeof receipt.action.asked === "string" ? parseTime(receipt.action.asked) : null;
  const until = typeof receipt.action.until === "string" ? parseTime(receipt.action.until) : null;
  const now = typeof opts.now === "number" ? opts.now : opts.now.getTime();
  if (asked !== null && until !== null) {
    if (now > until) run.fail("time", "The approval has expired.");
    else if (now < asked - 60_000) run.fail("time", "The approval is dated in the future.");
    else run.pass("time", "The approval is inside its validity window.");
  }
  return finish(action);
}

