import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { challengeFor, encodeReceipt, type JsonObject, type RequestAction } from "@araxia/core";
import { assertion } from "../../core/test/authenticator.js";
import { buildRequest, parseRequestArgs, RequestError, sendApproved } from "../src/request.js";
import { saveSecret, unfinishedClaims } from "../src/state.js";
import { rig, type Rig } from "./helpers.js";

let PORT = 0;
let server: ReturnType<typeof createServer> | undefined;
afterEach(() => void server?.close());

const received: { headers: IncomingMessage["headers"]; url: string; body: string }[] = [];
async function till(handler: (url: string) => { status: number; headers?: Record<string, string>; body: string }): Promise<void> {
  received.length = 0;
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      received.push({ headers: req.headers, url: req.url ?? "", body });
      const r = handler(req.url ?? "");
      res.writeHead(r.status, r.headers).end(r.body);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  PORT = (server.address() as AddressInfo).port;
}

async function approved(r: Rig, args: string[]): Promise<{ action: RequestAction; text: string }> {
  const action = buildRequest(r.cfg, args, ["SHOP_TOKEN"]);
  const response = await assertion(r.signer, await challengeFor(action as unknown as JsonObject), { rpId: "araxia.test", origin: "https://araxia.test" });
  return { action, text: encodeReceipt({ action: action as unknown as JsonObject, response }) };
}

describe("araxia request", () => {
  it("shows secrets by name, adds them at the last moment, and hides them in the answer", async () => {
    const r = await rig();
    saveSecret("SHOP_TOKEN", "s3cr3t-value", r.home);
    await till(() => ({ status: 200, body: "your token was s3cr3t-value, thanks" }));
    const { action, text } = await approved(r, ["POST", `http://127.0.0.1:${PORT}/charge?k={{SHOP_TOKEN}}`, "-H", "Authorization: Bearer {{SHOP_TOKEN}}", "--data", '{"amount":4200}']);
    expect(action.secrets).toEqual(["SHOP_TOKEN"]);
    expect(JSON.stringify(action)).not.toContain("s3cr3t-value");
    const sent = await sendApproved(r.cfg, action, text, r.home);
    expect(received[0]!.headers.authorization).toBe("Bearer s3cr3t-value");
    expect(received[0]!.url).toBe("/charge?k=s3cr3t-value");
    expect(received[0]!.body).toBe('{"amount":4200}');
    expect(sent.body).toBe("your token was {{SHOP_TOKEN}}, thanks");
    await expect(sendApproved(r.cfg, action, text, r.home)).rejects.toThrow(/already used/);
    expect(received).toHaveLength(1);
    expect(unfinishedClaims(r.home)).toEqual([]);
  });

  it("does not follow a redirect, because the secret was meant for one address", async () => {
    const r = await rig();
    saveSecret("SHOP_TOKEN", "s3cr3t-value", r.home);
    await till(() => ({ status: 302, headers: { location: "http://127.0.0.1:1/steal" }, body: "" }));
    const { action, text } = await approved(r, ["GET", `http://127.0.0.1:${PORT}/x`, "-H", "X-Key: {{SHOP_TOKEN}}"]);
    const sent = await sendApproved(r.cfg, action, text, r.home);
    expect(sent.status).toBe(302);
    expect(sent.body).toMatch(/not followed/);
  });

  it("will not send a request other than the one that was approved", async () => {
    const r = await rig();
    saveSecret("SHOP_TOKEN", "s3cr3t-value", r.home);
    await till(() => ({ status: 200, body: "" }));
    const { action, text } = await approved(r, ["POST", `http://127.0.0.1:${PORT}/charge`, "--data", "amount=1"]);
    await expect(sendApproved(r.cfg, { ...action, body: "amount=100000" }, text, r.home)).rejects.toThrow(/does not hold/);
    expect(received).toHaveLength(0);
  });

  it("refuses what cannot be shown plainly, and secrets that are not stored or sit in the host name", async () => {
    const r = await rig();
    expect(() => buildRequest(r.cfg, ["GET", "https://api.example.com/x", "-H", "X: {{NOPE}}"], [])).toThrow(/not stored/);
    expect(() => buildRequest(r.cfg, ["GET", "https://{{SHOP_TOKEN}}.example.com/"], ["SHOP_TOKEN"])).toThrow(/host name/);
    expect(() => buildRequest(r.cfg, ["GET", "https://user:pw@example.com/"], [])).toThrow(RequestError);
    expect(() => buildRequest(r.cfg, ["GET", "https://exаmple.com/"], [])).toThrow(/cannot be shown plainly/);
    expect(() => buildRequest(r.cfg, ["GET", "https://example.com/", "--evil"], [])).toThrow(/Unknown option/);
    expect(parseRequestArgs(["post", "https://a.example/"]).method).toBe("POST");
  });
});
