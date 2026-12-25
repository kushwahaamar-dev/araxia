import { concat, fromB64u, toB64u, utf8, randomBytes, type Bytes } from "./bytes.js";

export type Direction = "to-phone" | "to-gate";

export interface Mailbox {
  /** Public name of the mailbox on the server. Derived from the secret, so the server cannot link it back. */
  id: string;
  keys: Record<Direction, CryptoKey>;
}

const IV_BYTES = 12;
const INFO = "araxia/mailbox/v2/";

/** 32 random bytes. It travels only in the QR code's URL fragment. */
export const newSecret = (): Bytes => randomBytes(32);

async function hkdf(base: CryptoKey, info: string, bits: number): Promise<ArrayBuffer> {
  return crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: utf8(INFO + info) }, base, bits);
}

export async function openMailbox(secret: Uint8Array): Promise<Mailbox> {
  if (secret.length !== 32) throw new Error("the mailbox secret must be 32 bytes");
  const base = await crypto.subtle.importKey("raw", secret as Bytes, "HKDF", false, ["deriveBits"]);
  const aes = async (dir: Direction): Promise<CryptoKey> =>
    crypto.subtle.importKey("raw", await hkdf(base, `key/${dir}`, 256), "AES-GCM", false, ["encrypt", "decrypt"]);
  return {
    id: toB64u(new Uint8Array(await hkdf(base, "id", 128))),
    keys: { "to-phone": await aes("to-phone"), "to-gate": await aes("to-gate") },
  };
}

function aad(box: Mailbox, dir: Direction, seq: number): Bytes {
  if (!Number.isSafeInteger(seq) || seq < 0) throw new Error("sequence must be a non-negative integer");
  return utf8(`${INFO}${box.id}/${dir}/${seq}`);
}

/** Output is a fresh random 96 bit IV followed by the ciphertext and tag. */
export async function seal(box: Mailbox, dir: Direction, seq: number, plaintext: Uint8Array): Promise<Bytes> {
  const iv = randomBytes(IV_BYTES);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(box, dir, seq) }, box.keys[dir], plaintext as Bytes);
  return concat(iv, new Uint8Array(ct));
}

/** Throws unless the message was sealed for this mailbox, this direction and this sequence number. */
export async function open(box: Mailbox, dir: Direction, seq: number, sealed: Uint8Array): Promise<Bytes> {
  if (sealed.length < IV_BYTES + 16) throw new Error("the message is too short");
  const iv = sealed.slice(0, IV_BYTES);
  const body = sealed.slice(IV_BYTES);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: aad(box, dir, seq) }, box.keys[dir], body));
}

export const secretToFragment = (secret: Uint8Array): string => toB64u(secret);
export const secretFromFragment = (fragment: string): Bytes => fromB64u(fragment);
