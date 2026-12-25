import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { challengeFor, encodeReceipt, type JsonObject, type RequestAction } from "@araxia/core";
import { assertion } from "../../core/test/authenticator.js";
import { buildRequest, sendApproved } from "../src/request.js";
import { saveSecret } from "../src/state.js";
import { rig, type Rig } from "./helpers.js";

// Attacks on `araxia request`: what the person is shown against what is sent, and what comes back to the agent.
let server: ReturnType<typeof createServer> | undefined;
afterEach(() => void server?.close());

async function serve(handler: (url: string, headers: Record<string, string | string[] | undefined>) => string): Promise<{ port: number; paths: string[] }> {
  const paths: string[] = [];
  server = createServer((req, res) => {
    paths.push(req.url ?? "");
    res.writeHead(200).end(handler(req.url ?? "", req.headers));
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { port: (server.address() as AddressInfo).port, paths };
}

async function approved(r: Rig, args: string[], secrets: string[]): Promise<{ action: RequestAction; text: string }> {
  const action = buildRequest(r.cfg, args, secrets);
  const response = await assertion(r.signer, await challengeFor(action as unknown as JsonObject), { rpId: "araxia.test", origin: "https://araxia.test" });
  return { action, text: encodeReceipt({ action: action as unknown as JsonObject, response }) };
}

describe("the answer that comes back to the agent", () => {
  it("control: a server that repeats the secret as it was sent gets it hidden", async () => {
    const r = await rig();
    saveSecret("KEY", "plain-secret-value", r.home);
    const s = await serve((_u, h) => `you sent ${String(h["x-key"])}`);
    const { action, text } = await approved(r, ["GET", `http://127.0.0.1:${s.port}/`, "-H", "X-Key: {{KEY}}"], ["KEY"]);
    expect((await sendApproved(r.cfg, action, text, r.home)).body).not.toContain("plain-secret-value");
  });

  it.each([
    ["percent-encoded, as a server that echoes the address does", (v: string) => encodeURIComponent(v)],
    ["base64, as Basic authentication carries it", (v: string) => Buffer.from(v).toString("base64")],
    ["inside a longer base64 string, as user:password carries it", (v: string) => Buffer.from(`ab:${v}`).toString("base64")],
    ["as a JSON string with the quote escaped", (v: string) => JSON.stringify(v).slice(1, -1)],
  ])("a server that repeats the secret %s does not hand it to the agent", async (_why, encode) => {
    const r = await rig();
    const secret = 'pa ss&"word/with+odd=chars';
    saveSecret("KEY", secret, r.home);
    const s = await serve((_u, h) => encode(String(h["x-key"])));
    const { action, text } = await approved(r, ["GET", `http://127.0.0.1:${s.port}/`, "-H", "X-Key: {{KEY}}"], ["KEY"]);
    const body = (await sendApproved(r.cfg, action, text, r.home)).body;
    expect(body).not.toContain(encode(secret));
    expect(body).not.toContain(encode(secret).slice(8, -4));
  });
});

describe("what is shown against what is sent", () => {
  // fetch folds /a/../b to /b before sending, so the address the person saw is not the one that is hit. Such addresses are refused.
  it.each([
    ["a path with dot segments", "/v1/read-only/../admin/delete-all"],
    ["an encoded dot segment", "/v1/safe/%2e%2e/admin"],
    ["a dot segment half encoded", "/v1/safe/.%2E/admin"],
  ])("%s is not accepted in an address", async (_why, path) => {
    const r = await rig();
    expect(() => buildRequest(r.cfg, ["GET", `http://127.0.0.1:9${path}`], [])).toThrow(/path segments/);
  });

  it("a backslash, which the URL parser reads as a slash, is not accepted in an address", async () => {
    const r = await rig();
    expect(() => buildRequest(r.cfg, ["GET", "https://evil.example\\@api.example.com/x"], [])).toThrow();
  });
});
