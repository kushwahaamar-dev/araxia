import { equalBytes, fromB64u, fromUtf8, sha256, utf8, type Bytes } from "./bytes.js";
import { derToRawP256 } from "./der.js";
import { parseJson } from "./json.js";

export type Alg = "ES256" | "RS256" | "EdDSA";
export const COSE_ALG: Record<number, Alg> = { [-7]: "ES256", [-257]: "RS256", [-8]: "EdDSA" };
export const COSE_IDS = [-7, -257, -8] as const;

export interface PinnedKey {
  credentialId: string;
  alg: Alg;
  /** SubjectPublicKeyInfo DER, base64url. */
  publicKey: string;
}

export interface AuthData {
  rpIdHash: Bytes;
  userPresent: boolean;
  userVerified: boolean;
  counter: number;
}

/** A sign-in response is exactly 37 bytes. A registration carries attested credential data after them. */
export function parseAuthenticatorData(bytes: Uint8Array, registration = false): AuthData {
  if (bytes.length < 37) throw new Error("fewer than 37 bytes");
  const flags = bytes[32]!;
  if (registration) {
    if ((flags & 0x40) === 0) throw new Error("no attested credential data");
  } else if (bytes.length !== 37 || (flags & 0xc0) !== 0) {
    throw new Error("expected exactly 37 bytes with no attested credential or extension data");
  }
  return {
    rpIdHash: bytes.slice(0, 32),
    userPresent: (flags & 0x01) !== 0,
    userVerified: (flags & 0x04) !== 0,
    counter: new DataView(bytes.buffer, bytes.byteOffset + 33, 4).getUint32(0),
  };
}

export interface ClientData {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin: boolean;
}

export function parseClientData(bytes: Uint8Array): ClientData {
  const obj = parseJson(fromUtf8(bytes));
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) throw new Error("not a JSON object");
  const { type, challenge, origin, crossOrigin } = obj;
  if (typeof type !== "string" || typeof challenge !== "string" || typeof origin !== "string") {
    throw new Error("type, challenge and origin must be text");
  }
  if (crossOrigin !== undefined && typeof crossOrigin !== "boolean") throw new Error("crossOrigin must be true or false");
  return { type, challenge, origin, crossOrigin: crossOrigin ?? false };
}

export async function rpIdHashes(rpIds: readonly string[]): Promise<Bytes[]> {
  return Promise.all(rpIds.map((id) => sha256(utf8(id))));
}

export function matchesRpId(hash: Uint8Array, hashes: readonly Uint8Array[]): boolean {
  return hashes.some((h) => equalBytes(h, hash));
}

const IMPORT: Record<Alg, { algorithm: AlgorithmIdentifier | RsaHashedImportParams | EcKeyImportParams; verify: AlgorithmIdentifier | EcdsaParams }> = {
  ES256: { algorithm: { name: "ECDSA", namedCurve: "P-256" }, verify: { name: "ECDSA", hash: "SHA-256" } },
  RS256: { algorithm: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, verify: { name: "RSASSA-PKCS1-v1_5" } },
  EdDSA: { algorithm: { name: "Ed25519" }, verify: { name: "Ed25519" } },
};

/** Imports a public key for the algorithm it is pinned under. Throws if the two disagree. */
export async function importPublicKey(key: Pick<PinnedKey, "alg" | "publicKey">): Promise<CryptoKey> {
  if (!Object.hasOwn(IMPORT, key.alg)) throw new Error(`unsupported algorithm ${key.alg}`);
  const imported = await crypto.subtle.importKey("spki", fromB64u(key.publicKey), IMPORT[key.alg].algorithm, true, ["verify"]);
  const algo = imported.algorithm as RsaHashedKeyAlgorithm;
  if (key.alg === "RS256" && algo.modulusLength < 2048) throw new Error("RSA key is shorter than 2048 bits");
  return imported;
}

/** Signature over authenticatorData || SHA-256(clientDataJSON), as WebAuthn defines it. */
export async function verifySignature(key: PinnedKey, signed: Uint8Array, signature: Uint8Array): Promise<void> {
  const publicKey = await importPublicKey(key);
  let raw: Uint8Array = signature;
  if (key.alg === "ES256") raw = derToRawP256(signature);
  else if (key.alg === "EdDSA" && signature.length !== 64) throw new Error("an Ed25519 signature is 64 bytes");
  const ok = await crypto.subtle.verify(IMPORT[key.alg].verify, publicKey, raw as Bytes, signed as Bytes);
  if (!ok) throw new Error("the signature does not match");
}
