# @araxia/core

The format and the checks. It uses only WebCrypto, has no dependencies, and runs unchanged in Node 22 and in a browser.

## What is in it

- `action.ts`: the action types for `run`, `request` and `pay`. `FIELDS` is the one table that says how each field is shown (label, order, loud / plain / quiet). `describe(action)` turns an action into rows, and the approval page, the gate prompt and the verify page all use those rows. `actionProblems(x)` lists everything that cannot be shown plainly: unknown kind or fields, wrong types, control characters, direction overrides and other invisible characters, mixed alphabets inside a word, non-ASCII or credential-carrying addresses, and secret placeholders that do not match the `secrets` list. An empty list means the page may offer the button.
- `json.ts`: a strict JSON parser (no duplicate keys, no trailing data) and RFC 8785 `canonicalize`.
- `challenge.ts`: `challengeFor(action)` is SHA-256 of `araxia/approve/v2`, a zero byte, and the canonical action.
- `receipt.ts`: a receipt is the canonical JSON of `{ action, response }`, base64url encoded. `decodeReceipt` accepts exactly one spelling of each receipt.
- `verify.ts`: `verify(receipt, { expected, keys, rpIds, origins, now })` runs every check and returns each with `pass`, `fail` or `skip` and a sentence. `expected` is the action the verifier built itself, or `null` to check a receipt alone. The challenge is always rebuilt from the expected action when there is one.
- `der.ts`, `webauthn.ts`: strict DER to raw ECDSA conversion, authenticator data and client data parsing, signature checks for ES256, RS256 and EdDSA under the algorithm the key was pinned with.
- `enroll.ts`: `creationOptions` (only the three algorithms, user verification required), `readRegistration` (public key from the browser's response), `pinFromRegistration`.
- `mailbox.ts`: one 32 byte secret from the QR fragment gives the mailbox id and one AES-GCM key per direction. The direction and sequence number are part of the authenticated data.

## Checks, in report order

format, plain, action, credential, authenticatorData, clientData, rpId, origin, type, crossOrigin, challenge, userPresent, userVerified, signature, time.

The nonce check is the gate's job, because only the gate has state.

## Vectors

`vectors/good` and `vectors/bad` hold JSON files: `name`, `description`, `expect` (`ok` and the list of failing check ids), `receipt`, and `input` (expected action, pinned keys, rp ids, origins, `now`). Every bad vector fails exactly one check. `vectors/canonical.json` holds the RFC 8785 examples.

`npm run vectors -w @araxia/core` rewrites the software-signed vectors. `npm run chrome -w @araxia/core` records the `chrome-*` vector with Chrome's virtual authenticator.

## Not covered

- Registration uses attestation "none", so enrollment does not prove the device holds the private key. The first signed approval does.
- A request body must be text. Binary bodies are not representable.
- High-S ECDSA signatures are accepted, because real authenticators produce them.
