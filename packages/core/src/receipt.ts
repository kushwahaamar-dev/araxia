import { fromB64u, fromUtf8, toB64u, utf8 } from "./bytes.js";
import { canonicalize, parseJson, type JsonObject } from "./json.js";

export interface Response {
  credentialId: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
}

/** The action is kept as plain JSON here; whether it can be shown is a separate check. */
export interface Receipt {
  action: JsonObject;
  response: Response;
}

export const MAX_RECEIPT_CHARS = 256 * 1024;
const RESPONSE_KEYS = ["authenticatorData", "clientDataJSON", "credentialId", "signature"];

/** The receipt is its canonical JSON, base64url encoded. */
export function encodeReceipt(receipt: Receipt): string {
  return toB64u(utf8(canonicalize(receipt as unknown as JsonObject)));
}

/** Strict: one encoding per receipt, so any other spelling of the same content is refused. */
export function decodeReceipt(text: string): Receipt {
  if (text.length > MAX_RECEIPT_CHARS) throw new Error("the receipt is too large");
  const json = fromUtf8(fromB64u(text));
  const parsed = parseJson(json);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("the receipt is not an object");
  if (canonicalize(parsed) !== json) throw new Error("the JSON is not in RFC 8785 canonical form");
  const { action, response, ...rest } = parsed;
  if (Object.keys(rest).length > 0) throw new Error("the receipt has fields besides action and response");
  if (typeof action !== "object" || action === null || Array.isArray(action)) throw new Error("the action is missing");
  if (typeof response !== "object" || response === null || Array.isArray(response)) throw new Error("the response is missing");
  const keys = Object.keys(response).sort();
  if (keys.join() !== RESPONSE_KEYS.join() || !Object.values(response).every((v) => typeof v === "string")) {
    throw new Error("the response does not have exactly the four expected fields");
  }
  return { action, response: response as unknown as Response };
}
