// A software authenticator for tests. It makes the same bytes a browser hands back,
// with switches to make them wrong in one chosen way.
import { concat, fromB64u, sha256, toB64u, utf8, randomBytes, type Alg, type Bytes, type PinnedKey, type Registration, type Response } from "../src/index.js";

export interface SoftKey {
  key: PinnedKey;
  privateKey: CryptoKey;
}

const GEN: Record<Alg, { gen: EcKeyGenParams | RsaHashedKeyGenParams | AlgorithmIdentifier; sign: AlgorithmIdentifier | EcdsaParams }> = {
  ES256: { gen: { name: "ECDSA", namedCurve: "P-256" }, sign: { name: "ECDSA", hash: "SHA-256" } },
  RS256: {
    gen: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    sign: { name: "RSASSA-PKCS1-v1_5" },
  },
  EdDSA: { gen: { name: "Ed25519" }, sign: { name: "Ed25519" } },
};

export async function newKey(alg: Alg): Promise<SoftKey> {
  const pair = (await crypto.subtle.generateKey(GEN[alg].gen, true, ["sign", "verify"])) as CryptoKeyPair;
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  return { key: { credentialId: toB64u(randomBytes(32)), alg, publicKey: toB64u(spki) }, privateKey: pair.privateKey };
}

function intToDer(raw: Uint8Array): Uint8Array {
  let i = 0;
  while (i < raw.length - 1 && raw[i] === 0) i++;
  const body = raw.subarray(i);
  const padded = (body[0]! & 0x80) !== 0 ? concat(new Uint8Array([0]), body) : body;
  return concat(new Uint8Array([0x02, padded.length]), padded);
}

export function rawToDer(raw: Uint8Array): Bytes {
  const inner = concat(intToDer(raw.subarray(0, 32)), intToDer(raw.subarray(32)));
  return concat(new Uint8Array([0x30, inner.length]), inner);
}

export interface Flaws {
  rpId?: string;
  origin?: string;
  type?: string;
  crossOrigin?: boolean;
  flags?: number;
  counter?: number;
  /** Replaces the whole clientDataJSON text that gets signed and returned. */
  clientDataText?: string;
}

export async function assertion(signer: SoftKey, challenge: Uint8Array, flaws: Flaws = {}): Promise<Response> {
  const authenticatorData = new Uint8Array(37);
  authenticatorData.set(await sha256(utf8(flaws.rpId ?? "araxia.test")), 0);
  authenticatorData[32] = flaws.flags ?? 0x05;
  new DataView(authenticatorData.buffer).setUint32(33, flaws.counter ?? 1);
  const clientDataText =
    flaws.clientDataText ??
    JSON.stringify({
      type: flaws.type ?? "webauthn.get",
      challenge: toB64u(challenge),
      origin: flaws.origin ?? "https://araxia.test",
      crossOrigin: flaws.crossOrigin ?? false,
    });
  const clientDataJSON = utf8(clientDataText);
  const signed = concat(authenticatorData, await sha256(clientDataJSON));
  const sig = new Uint8Array(await crypto.subtle.sign(GEN[signer.key.alg].sign, signer.privateKey, signed));
  const signature = signer.key.alg === "ES256" ? rawToDer(sig) : sig;
  return {
    credentialId: signer.key.credentialId,
    authenticatorData: toB64u(authenticatorData),
    clientDataJSON: toB64u(clientDataJSON),
    signature: toB64u(signature),
  };
}

/** What a browser returns from credentials.create, as far as this library reads it. */
export async function registration(signer: SoftKey, challenge: Uint8Array, flaws: Flaws = {}): Promise<Registration> {
  const head = new Uint8Array(37);
  head.set(await sha256(utf8(flaws.rpId ?? "araxia.test")), 0);
  head[32] = flaws.flags ?? 0x45;
  const attested = concat(head, new Uint8Array(16), new Uint8Array([0, 32]), fromB64u(signer.key.credentialId), new Uint8Array([0xa0]));
  const clientData = JSON.stringify({
    type: flaws.type ?? "webauthn.create",
    challenge: toB64u(challenge),
    origin: flaws.origin ?? "https://araxia.test",
    crossOrigin: flaws.crossOrigin ?? false,
  });
  const algs = { ES256: -7, RS256: -257, EdDSA: -8 } as const;
  return {
    credentialId: signer.key.credentialId,
    clientDataJSON: toB64u(utf8(clientData)),
    authenticatorData: toB64u(attested),
    publicKey: signer.key.publicKey,
    publicKeyAlgorithm: algs[signer.key.alg],
  };
}
