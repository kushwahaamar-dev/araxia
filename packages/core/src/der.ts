import type { Bytes } from "./bytes.js";

const ORDER = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");

function readInteger(der: Uint8Array, at: number): { value: bigint; next: number } {
  if (der[at] !== 0x02) throw new Error("expected an INTEGER");
  const len = der[at + 1];
  if (len === undefined || len === 0 || len > 33) throw new Error("bad INTEGER length");
  const body = der.subarray(at + 2, at + 2 + len);
  if (body.length !== len) throw new Error("INTEGER runs past the end");
  if ((body[0]! & 0x80) !== 0) throw new Error("negative INTEGER");
  if (body.length > 1 && body[0] === 0 && (body[1]! & 0x80) === 0) throw new Error("INTEGER is not minimally encoded");
  const value = BigInt("0x" + Array.from(body, (b) => b.toString(16).padStart(2, "0")).join(""));
  if (value === 0n || value >= ORDER) throw new Error("INTEGER is outside 1 to n-1");
  return { value, next: at + 2 + len };
}

/**
 * Converts an ASN.1 DER ECDSA P-256 signature to the 64 byte r||s form WebCrypto wants.
 * Only the one shortest encoding is accepted, with nothing before or after it.
 */
export function derToRawP256(der: Uint8Array): Bytes {
  if (der.length < 8 || der.length > 72) throw new Error("signature has an impossible length");
  if (der[0] !== 0x30) throw new Error("expected a SEQUENCE");
  if (der[1] !== der.length - 2 || der[1] >= 0x80) throw new Error("SEQUENCE length is wrong or not in short form");
  const r = readInteger(der, 2);
  const s = readInteger(der, r.next);
  if (s.next !== der.length) throw new Error("bytes after the signature");
  const raw = new Uint8Array(64);
  for (const [value, offset] of [[r.value, 0], [s.value, 32]] as const) {
    let v = value;
    for (let i = 31; i >= 0; i--) {
      raw[offset + i] = Number(v & 0xffn);
      v >>= 8n;
    }
  }
  return raw;
}
