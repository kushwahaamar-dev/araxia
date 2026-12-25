import { describe, expect, it } from "vitest";
import { COSE_IDS, creationOptions, pinFromRegistration, randomBytes, requestOptions, toB64u } from "../src/index.js";
import { newKey, registration } from "./authenticator.js";
import { ORIGINS, RP_IDS } from "./fixtures.js";

const expectFor = (challenge: Uint8Array) => ({ challenge: challenge as ReturnType<typeof randomBytes>, rpIds: RP_IDS, origins: ORIGINS });

describe("enrolling a passkey", () => {
  it.each(["ES256", "RS256", "EdDSA"] as const)("pins a %s key from a browser response", async (alg) => {
    const signer = await newKey(alg);
    const challenge = randomBytes(32);
    const pinned = await pinFromRegistration(await registration(signer, challenge), expectFor(challenge));
    expect(pinned).toEqual(signer.key);
  });

  it("only asks the browser for algorithms it can verify, and requires user verification", () => {
    const o = creationOptions({ rpId: "araxia.test", rpName: "Araxia", challenge: randomBytes(32), userId: randomBytes(16), userName: "key" });
    expect(o.pubKeyCredParams.map((p) => p.alg)).toEqual([...COSE_IDS]);
    expect(o.authenticatorSelection?.userVerification).toBe("required");
    expect(o.attestation).toBe("none");
    expect(requestOptions("araxia.test", randomBytes(32), toB64u(randomBytes(8))).userVerification).toBe("required");
  });

  it.each([
    ["wrong challenge", {}, randomBytes(32)],
    ["wrong rp id", { rpId: "evil.example" }, undefined],
    ["wrong origin", { origin: "https://evil.example" }, undefined],
    ["wrong type", { type: "webauthn.get" }, undefined],
    ["cross origin", { crossOrigin: true }, undefined],
    ["no user verification", { flags: 0x41 }, undefined],
    ["no attested data", { flags: 0x05 }, undefined],
  ])("refuses %s", async (_n, flaws, otherChallenge) => {
    const signer = await newKey("ES256");
    const challenge = randomBytes(32);
    const reg = await registration(signer, challenge, flaws);
    await expect(pinFromRegistration(reg, expectFor(otherChallenge ?? challenge))).rejects.toThrow();
  });

  it("refuses an algorithm outside ES256, RS256 and EdDSA, and a key that does not fit its algorithm", async () => {
    const signer = await newKey("ES256");
    const challenge = randomBytes(32);
    const reg = await registration(signer, challenge);
    await expect(pinFromRegistration({ ...reg, publicKeyAlgorithm: -35 }, expectFor(challenge))).rejects.toThrow();
    await expect(pinFromRegistration({ ...reg, publicKeyAlgorithm: -8 }, expectFor(challenge))).rejects.toThrow();
  });
});
