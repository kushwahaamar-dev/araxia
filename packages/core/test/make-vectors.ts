// Writes packages/core/vectors. Run with: npm run vectors -w @araxia/core
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalize, encodeReceipt, fromB64u, toB64u, utf8, verify, type Action, type CheckId, type JsonObject, type PinnedKey, type Receipt } from "../src/index.js";
import { newKey, type Flaws, type SoftKey } from "./authenticator.js";
import { NOW, ORIGINS, RP_IDS, pay, receiptFor, request, run } from "./fixtures.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "vectors");
// vectors/good/chrome-*.json come from test/chrome/capture.py and are kept
for (const dir of ["good", "bad"]) {
  mkdirSync(join(root, dir), { recursive: true });
  for (const f of readdirSync(join(root, dir))) if (!f.startsWith("chrome-")) rmSync(join(root, dir, f));
}

interface Input {
  expected: Action | null;
  keys: PinnedKey[];
  rpIds: string[];
  origins: string[];
  now: string;
}

async function emit(dir: "good" | "bad", name: string, description: string, receipt: string, input: Input, fails: CheckId[]): Promise<void> {
  const verdict = await verify(receipt, { ...input, now: Date.parse(input.now) });
  const got = verdict.checks.filter((c) => c.status === "fail").map((c) => c.id);
  if (JSON.stringify(got) !== JSON.stringify(fails)) throw new Error(`${name}: expected ${fails.join()} to fail, got ${got.join()}`);
  const file = { name, description, expect: { ok: fails.length === 0, fails }, receipt, input };
  writeFileSync(join(root, dir, `${name}.json`), JSON.stringify(file, null, 2) + "\n");
}

const [es, rs, ed, other] = await Promise.all([newKey("ES256"), newKey("RS256"), newKey("EdDSA"), newKey("ES256")]);
const input = (signer: SoftKey, expected: Action | null, extra: Partial<Input> = {}): Input => ({
  expected,
  keys: [signer.key],
  rpIds: RP_IDS,
  origins: ORIGINS,
  now: new Date(NOW).toISOString(),
  ...extra,
});
const text = (r: Receipt): string => encodeReceipt(r);
const A = pay(1);
const B = pay(2, { payee: "Someone Else", amount: "4200.00" });

for (const [signer, action, label] of [[es, A, "es256-pay"], [rs, run(), "rs256-run"], [ed, request(), "eddsa-request"]] as const) {
  await emit("good", label, `A valid receipt signed with ${signer.key.alg}, checked against the action the verifier expected.`, text(await receiptFor(signer, action)), input(signer, action), []);
}
await emit("good", "es256-pay-no-expected", "A valid receipt checked on its own, with no expected action.", text(await receiptFor(es, A)), input(es, null), []);

const bad = async (name: string, description: string, fails: CheckId[], receipt: string, inp: Input): Promise<void> => emit("bad", name, description, receipt, inp, fails);
const flawed = async (name: string, description: string, fails: CheckId[], flaws: Flaws, inp: Partial<Input> = {}): Promise<void> =>
  bad(name, description, fails, text(await receiptFor(es, A, { flaws })), input(es, A, inp));

await bad("response-for-another-action", "The passkey signed a different action; the receipt carries action A.", ["challenge"], text(await receiptFor(es, A, { challengeOf: B })), input(es, A));
await bad(
  "signature-over-different-client-data",
  "The signature is genuine but covers other clientDataJSON text than the receipt carries.",
  ["signature"],
  text(await receiptFor(es, A, { mutate: (r) => void (r.response.clientDataJSON = toB64u(utf8(new TextDecoder().decode(fromB64u(r.response.clientDataJSON)).replace("{", "{ ")))) })),
  input(es, A),
);
await flawed("wrong-rp-id", "Signed for another relying party id.", ["rpId"], { rpId: "evil.example" });
await flawed("wrong-origin", "Signed on another origin.", ["origin"], { origin: "https://evil.example" });
await flawed("cross-origin", "The browser flagged a cross-origin request.", ["crossOrigin"], { crossOrigin: true });
await flawed("no-user-verification", "User presence without user verification.", ["userVerified"], { flags: 0x01 });
await flawed("no-user-presence", "User verification flag without presence.", ["userPresent"], { flags: 0x04 });
await flawed("registration-type", "The client data says webauthn.create.", ["type"], { type: "webauthn.create" });
await flawed("expired", "The receipt is checked after its validity window.", ["time"], {}, { now: "2026-12-25T10:10:00Z" });
await flawed("not-yet-valid", "The receipt is checked long before it was asked.", ["time"], {}, { now: "2026-12-25T09:00:00Z" });
await bad("another-key-unknown-credential", "Signed by a key this machine never pinned.", ["credential"], text(await receiptFor(other, A)), input(es, A));
await bad(
  "another-key-same-credential-id",
  "Signed by another key that claims the pinned credential id.",
  ["signature"],
  text(await receiptFor(other, A, { mutate: (r) => void (r.response.credentialId = es.key.credentialId) })),
  input(es, A),
);
await bad(
  "algorithm-confusion",
  "A P-256 key pinned under the label EdDSA.",
  ["signature"],
  text(await receiptFor(es, A)),
  input(es, A, { keys: [{ ...es.key, alg: "EdDSA" }] }),
);
await bad("changed-action", "The amount was changed after approval; the machine expected the original.", ["action"], text(await receiptFor(es, A, { mutate: (r) => void (r.action.amount = "4200.00") })), input(es, A));
await bad("changed-action-no-expected", "The same change with no expected action: the challenge no longer matches.", ["challenge"], text(await receiptFor(es, A, { mutate: (r) => void (r.action.amount = "4200.00") })), input(es, null));
await bad(
  "tampered-authenticator-data",
  "A counter byte changed after signing.",
  ["signature"],
  text(await receiptFor(es, A, { mutate: (r) => void (r.response.authenticatorData = toB64u(Uint8Array.from(fromB64u(r.response.authenticatorData), (b, i) => (i === 36 ? b ^ 1 : b)))) })),
  input(es, A),
);

const good = await receiptFor(es, A);
const goodJson = canonicalize(good as unknown as JsonObject);
await bad("non-canonical-json-whitespace", "Same content, JSON with extra spaces.", ["format"], toB64u(utf8(JSON.stringify(good, null, 1))), input(es, A));
await bad("non-canonical-json-key-order", "Same content, keys in another order.", ["format"], toB64u(utf8(JSON.stringify({ response: good.response, action: good.action }))), input(es, A));
await bad("duplicated-keys", "The signature key appears twice.", ["format"], toB64u(utf8(goodJson.replace('"signature":', `"signature":"AA","signature":`))), input(es, A));
await bad("trailing-bytes-in-json", "JSON followed by a newline.", ["format"], toB64u(utf8(goodJson + "\n")), input(es, A));
await bad("trailing-characters-in-base64", "A stray character after the base64url text.", ["format"], encodeReceipt(good) + "A", input(es, A));
await bad("padded-base64", "Base64 with padding.", ["format"], encodeReceipt(good) + "=", input(es, A));

const derCase = async (name: string, description: string, edit: (der: Uint8Array) => Uint8Array, wantShortR = false): Promise<void> => {
  // the padded-integer case needs an r with no leading zero byte to start from
  for (let tries = 0; tries < 50; tries++) {
    const r = await receiptFor(es, A);
    const der = fromB64u(r.response.signature);
    if (wantShortR && der[3]! > 32) continue;
    r.response.signature = toB64u(edit(der));
    return bad(name, description, ["signature"], text(r), input(es, A));
  }
  throw new Error(`${name}: no suitable signature found`);
};
const withLen = (der: Uint8Array, body: Uint8Array): Uint8Array => Uint8Array.from([der[0]!, body.length, ...body]);
const parts = (der: Uint8Array): { r: Uint8Array; s: Uint8Array } => {
  const rl = der[3]!;
  return { r: der.slice(4, 4 + rl), s: der.slice(6 + rl) };
};
const intOf = (b: Uint8Array): number[] => [0x02, b.length, ...b];
await derCase("der-padded-integer", "r has a needless leading zero.", (d) => {
  const { r, s } = parts(d);
  return withLen(d, Uint8Array.from([...intOf(Uint8Array.from([0, ...r])), ...intOf(s)]));
}, true);
await derCase("der-long-form-length", "The sequence length is written in long form.", (d) => Uint8Array.from([0x30, 0x81, d[1]!, ...d.slice(2)]));
await derCase("der-trailing-byte", "One extra byte after the signature.", (d) => Uint8Array.from([...d, 0]));
await derCase("der-truncated", "The last byte is missing.", (d) => d.slice(0, -1));
await derCase("der-raw-signature", "A raw 64 byte r||s instead of DER.", (d) => {
  const { r, s } = parts(d);
  const fit = (x: Uint8Array): number[] => [...new Uint8Array(32 - Math.min(32, x.length)), ...x.slice(Math.max(0, x.length - 32))];
  return Uint8Array.from([...fit(r), ...fit(s)]);
});
await derCase("der-wrong-tag", "The sequence tag is changed.", (d) => Uint8Array.from([0x31, ...d.slice(1)]));
await derCase("der-negative-integer", "r is written without the zero that keeps it positive.", (d) => {
  const { r, s } = parts(d);
  const neg = r[0] === 0 ? r.slice(1) : Uint8Array.from([r[0]! | 0x80, ...r.slice(1)]);
  return withLen(d, Uint8Array.from([...intOf(neg), ...intOf(s)]));
});
await derCase("der-zero-r", "r is zero.", (d) => withLen(d, Uint8Array.from([...intOf(Uint8Array.from([0])), ...intOf(parts(d).s)])));

const plainCase = async (name: string, description: string, action: unknown): Promise<void> => {
  const a = action as Action;
  await bad(name, description, ["plain"], text(await receiptFor(es, a)), input(es, a));
};
await plainCase("direction-override-in-payee", "The payee contains a right-to-left override.", pay(1, { payee: "Maple \u202Erewop" }));
await plainCase("lookalike-letters-in-payee", "The payee mixes a Cyrillic letter into a Latin word.", pay(1, { payee: "Ma\u0440le Power" }));
await plainCase("control-character-in-memo", "The memo holds a carriage return.", pay(1, { memo: "line\rbreak" }));
await plainCase("unknown-field", "The action has a field no page knows how to show.", { ...pay(1), tip: "5.00" });
await plainCase("unknown-kind", "The action is of a kind that does not exist.", { ...pay(1), kind: "transfer" });
await plainCase("lookalike-host", "The address uses a non-ASCII host.", { ...request(), url: "https://api.exаmple.com/v1/charges" });

await bad(
  "client-data-duplicate-key",
  "clientDataJSON repeats the origin key; it is signed as given.",
  ["clientData"],
  text(
    await receiptFor(es, A, {
      flaws: { clientDataText: `{"type":"webauthn.get","challenge":"x","origin":"https://araxia.test","origin":"https://evil.example"}` },
    }),
  ),
  input(es, A),
);
await bad(
  "authenticator-data-with-extensions",
  "The authenticator data sets the extension data flag.",
  ["authenticatorData"],
  text(await receiptFor(es, A, { flaws: { flags: 0x85 } })),
  input(es, A),
);
console.log("vectors written");
