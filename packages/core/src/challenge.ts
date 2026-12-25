import { concat, sha256, utf8, type Bytes } from "./bytes.js";
import { canonicalize, type Json } from "./json.js";

export const CHALLENGE_DOMAIN = "araxia/approve/v2";

/** SHA-256 over the domain string, a zero byte, and the canonical action in UTF-8. */
export async function challengeFor(action: Json): Promise<Bytes> {
  return sha256(concat(utf8(CHALLENGE_DOMAIN), new Uint8Array([0]), utf8(canonicalize(action))));
}
