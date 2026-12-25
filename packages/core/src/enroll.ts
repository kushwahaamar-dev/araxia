import { fromB64u, toB64u, type Bytes } from "./bytes.js";
import { matchesRpId, parseAuthenticatorData, parseClientData, rpIdHashes, COSE_ALG, COSE_IDS, importPublicKey, type PinnedKey } from "./webauthn.js";

export interface EnrollOptionsInput {
  rpId: string;
  rpName: string;
  /** Random per ceremony. */
  challenge: Bytes;
  /** A stable random handle for this key, not a name or an email. */
  userId: Bytes;
  userName: string;
}

/** Options for navigator.credentials.create that can only produce a key this library can verify. */
export function creationOptions(i: EnrollOptionsInput): PublicKeyCredentialCreationOptions {
  return {
    rp: { id: i.rpId, name: i.rpName },
    user: { id: i.userId, name: i.userName, displayName: i.userName },
    challenge: i.challenge,
    pubKeyCredParams: COSE_IDS.map((alg) => ({ type: "public-key" as const, alg })),
    authenticatorSelection: { userVerification: "required", residentKey: "discouraged" },
    attestation: "none",
    timeout: 120_000,
  };
}

/** Options for navigator.credentials.get for one action's challenge. */
export function requestOptions(rpId: string, challenge: Bytes, credentialId: string): PublicKeyCredentialRequestOptions {
  return {
    rpId,
    challenge,
    allowCredentials: [{ type: "public-key", id: fromB64u(credentialId) }],
    userVerification: "required",
    timeout: 120_000,
  };
}

/** What a browser hands back after create, as plain base64url text so it can travel. */
export interface Registration {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  /** SubjectPublicKeyInfo DER from getPublicKey(). */
  publicKey: string;
  /** COSE algorithm number from getPublicKeyAlgorithm(). */
  publicKeyAlgorithm: number;
}

export function readRegistration(credential: PublicKeyCredential): Registration {
  const r = credential.response as AuthenticatorAttestationResponse;
  const spki = r.getPublicKey();
  if (spki === null) throw new Error("the browser did not return the public key");
  return {
    credentialId: toB64u(new Uint8Array(credential.rawId)),
    clientDataJSON: toB64u(new Uint8Array(r.clientDataJSON)),
    authenticatorData: toB64u(new Uint8Array(r.getAuthenticatorData())),
    publicKey: toB64u(new Uint8Array(spki)),
    publicKeyAlgorithm: r.getPublicKeyAlgorithm(),
  };
}

/**
 * Checks a registration against what we asked for and returns the key to pin.
 * Throws with a plain sentence if anything is off. With attestation "none" this does
 * not prove the authenticator holds the private key; the first signed approval does.
 */
export async function pinFromRegistration(
  reg: Registration,
  expect: { challenge: Bytes; rpIds: readonly string[]; origins: readonly string[] },
): Promise<PinnedKey> {
  const client = parseClientData(fromB64u(reg.clientDataJSON));
  if (client.type !== "webauthn.create") throw new Error("the browser did not report a registration");
  if (client.crossOrigin) throw new Error("the registration came from a frame on another site");
  if (client.challenge !== toB64u(expect.challenge)) throw new Error("the registration answers a different challenge");
  if (!expect.origins.includes(client.origin)) throw new Error(`the registration came from ${client.origin}, which is not allowed`);

  const bytes = fromB64u(reg.authenticatorData);
  const auth = parseAuthenticatorData(bytes, true);
  if (!matchesRpId(auth.rpIdHash, await rpIdHashes(expect.rpIds))) throw new Error("the key was made for a different site");
  if (!auth.userPresent || !auth.userVerified) throw new Error("the authenticator did not verify a person");

  const alg = COSE_ALG[reg.publicKeyAlgorithm];
  if (alg === undefined) throw new Error(`algorithm ${reg.publicKeyAlgorithm} is not one of ES256, RS256 or EdDSA`);
  const key: PinnedKey = { credentialId: reg.credentialId, alg, publicKey: reg.publicKey };
  await importPublicKey(key);
  return key;
}
