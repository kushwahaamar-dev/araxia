import { beforeAll, describe, expect, it } from "vitest";
import { actionProblems, decodeReceipt, describe as rows, encodeReceipt, fromB64u, toB64u, utf8, verify, type Action, type Receipt, type RunAction } from "../src/index.js";
import { newKey, rawToDer, type SoftKey } from "./authenticator.js";
import { NOW, ORIGINS, RP_IDS, pay, receiptFor, run } from "./fixtures.js";

// Attacks on the receipt checks. Tests named "refuses" passed on the first try: the attack failed.
let signer: SoftKey;
let other: SoftKey;
beforeAll(async () => {
  signer = await newKey("ES256");
  other = await newKey("ES256");
});

const check = (r: Receipt, over: { now?: number; expected?: Action } = {}) =>
  verify(encodeReceipt(r), { expected: over.expected ?? pay(1), keys: [signer.key], rpIds: RP_IDS, origins: ORIGINS, now: over.now ?? NOW });
const failedIds = async (r: Receipt, over: { now?: number; expected?: Action } = {}) => (await check(r, over)).checks.filter((c) => c.status === "fail").map((c) => c.id);

describe("refuses a response that is wrong in one way", () => {
  it.each([
    ["another site's rpId", { rpId: "evil.test" }, "rpId"],
    ["another origin", { origin: "https://evil.test" }, "origin"],
    ["a registration ceremony", { type: "webauthn.create" }, "type"],
    ["a frame on another site", { crossOrigin: true }, "crossOrigin"],
    ["no user presence", { flags: 0x04 }, "userPresent"],
    ["no user verification", { flags: 0x01 }, "userVerified"],
    ["attested data after the flags", { flags: 0x45 }, "authenticatorData"],
  ])("%s", async (_why, flaws, id) => {
    expect(await failedIds(await receiptFor(signer, pay(1), { flaws }))).toContain(id);
  });

  it("a challenge for another action, signed by the right key", async () => {
    expect(await failedIds(await receiptFor(signer, pay(1), { challengeOf: pay(2) }))).toContain("challenge");
  });

  it("a duplicate challenge key in the client data, where a lenient parser takes the last", async () => {
    const good = await receiptFor(signer, pay(1));
    const text = new TextDecoder().decode(fromB64u(good.response.clientDataJSON));
    const dup = text.replace("{", `{"challenge":"AAAA",`);
    const r = await receiptFor(signer, pay(1), { flaws: { clientDataText: dup } });
    expect((await check(r)).ok).toBe(false);
  });

  it("another key's credential id on a signature from the pinned key", async () => {
    const r = await receiptFor(signer, pay(1), { mutate: (x) => void (x.response.credentialId = other.key.credentialId) });
    expect(await failedIds(r)).toContain("credential");
  });

  it("a signature from a key that is not pinned, under the pinned credential id", async () => {
    const r = await receiptFor(other, pay(1), { mutate: (x) => void (x.response.credentialId = signer.key.credentialId) });
    expect(await failedIds(r)).toContain("signature");
  });

  it("a signature with bytes after it", async () => {
    const r = await receiptFor(signer, pay(1), { mutate: (x) => void (x.response.signature = toB64u(new Uint8Array([...fromB64u(x.response.signature), 0]))) });
    expect(await failedIds(r)).toContain("signature");
  });

  it("an approval a minute after it expired, and one dated far ahead", async () => {
    const r = await receiptFor(signer, pay(1));
    expect(await failedIds(r, { now: Date.parse("2026-12-25T10:06:00Z") })).toContain("time");
    expect(await failedIds(r, { now: Date.parse("2026-12-25T08:00:00Z") })).toContain("time");
  });

  it("an action whose time window is reversed", () => {
    const bad = { ...pay(1), asked: "2026-12-25T10:05:00Z", until: "2026-12-25T10:00:00Z" };
    expect(actionProblems(bad).length).toBeGreaterThan(0);
  });
});

describe("refuses a receipt written another way", () => {
  const good = async () => encodeReceipt(await receiptFor(signer, pay(1)));
  const json = async () => new TextDecoder().decode(fromB64u(await good()));

  it("with padding, whitespace, or a different base64 alphabet", async () => {
    const t = await good();
    for (const bad of [`${t}=`, ` ${t}`, `${t}\n`, t.replaceAll("-", "+").replaceAll("_", "/")]) {
      if (bad === t) continue;
      expect(() => decodeReceipt(bad), bad.slice(-6)).toThrow();
    }
  });

  it("as pretty-printed JSON, with reordered keys, with an extra field, or with a duplicate key", async () => {
    const j = await json();
    const o = JSON.parse(j) as Record<string, unknown>;
    for (const bad of [JSON.stringify(o, null, 1), JSON.stringify({ response: o.response, action: o.action }), JSON.stringify({ ...o, extra: 1 }), j.replace('"action":', '"action":{},"action":')]) {
      expect(() => decodeReceipt(toB64u(utf8(bad)))).toThrow();
    }
  });

  it("with a __proto__ field in the action", async () => {
    const j = (await json()).replace('"amount"', '"__proto__":"x","amount"');
    const text = toB64u(utf8(j));
    const parsed = decodeReceipt(text);
    expect(actionProblems(parsed.action).length).toBeGreaterThan(0);
  });
});

describe("what a person is shown", () => {
  it("is different for a command whose argument holds a line break and a command with two arguments", () => {
    const two: RunAction = { ...run(), argv: ["git", "push", "origin", "main"] };
    const one: RunAction = { ...run(), argv: ["git", "push", "origin\nmain"] };
    expect(actionProblems(one)).toEqual([]);
    const lines = (a: RunAction) => rows(a).find((r) => r.key === "argv")!.lines;
    expect(lines(one)).not.toEqual(lines(two));
  });

  it("flags a payee written wholly in Cyrillic letters that look Latin", () => {
    const real = pay(1, { payee: "Apex Power" });
    const fake = pay(1, { payee: "\u0410\u0440\u0435\u0445 Power" });
    expect(actionProblems(real)).toEqual([]);
    expect(actionProblems(fake).length).toBeGreaterThan(0);
  });
});

describe("a signature in its other valid form", () => {
  it("is accepted for the same approval, which does not make a second approval", async () => {
    const r = await receiptFor(signer, pay(1));
    const raw = fromB64u(r.response.signature);
    // flip s to n - s: the same signature in its other valid form
    const n = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
    const derInt = (b: Uint8Array, at: number): [bigint, number] => [BigInt("0x" + [...b.subarray(at + 2, at + 2 + b[at + 1]!)].map((x) => x.toString(16).padStart(2, "0")).join("")), at + 2 + b[at + 1]!];
    const [rv, next] = derInt(raw, 2);
    const [sv] = derInt(raw, next);
    const hex = (v: bigint) => v.toString(16).padStart(64, "0");
    const fromHex = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
    const flipped = rawToDer(new Uint8Array([...fromHex(hex(rv)), ...fromHex(hex(n - sv))]));
    r.response.signature = toB64u(flipped);
    // the nonce, not the signature, is what a gate spends, so a second spelling of the same approval buys nothing
    expect((await check(r)).ok).toBe(true);
  });
});
