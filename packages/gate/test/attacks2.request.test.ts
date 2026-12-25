import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { challengeFor, encodeReceipt, type JsonObject, type RequestAction } from "@araxia/core";
import { assertion } from "../../core/test/authenticator.js";
import { buildRequest, sendApproved } from "../src/request.js";
import { saveSecret } from "../src/state.js";
import { rig, type Rig } from "./helpers.js";

// Round 2. A failing test means the agent got to read a secret, or the request was not the one shown.
let server: ReturnType<typeof createServer> | undefined;
afterEach(() => void server?.close());

async function serve(handler: (headers: Record<string, string | string[] | undefined>) => string): Promise<number> {
  server = createServer((req, res) => void res.writeHead(200).end(handler(req.headers)));
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return (server.address() as AddressInfo).port;
}

async function approved(r: Rig, args: string[], secrets: string[]): Promise<{ action: RequestAction; text: string }> {
  const action = buildRequest(r.cfg, args, secrets);
  const response = await assertion(r.signer, await challengeFor(action as unknown as JsonObject), { rpId: "araxia.test", origin: "https://araxia.test" });
  return { action, text: encodeReceipt({ action: action as unknown as JsonObject, response }) };
}

describe("an error message that carries the secret back to the agent", () => {
  it.each([
    ["a secret with a slash and an equals sign, placed where a header name goes", "abc/def=ghi-SECRET", "{{KEY}}: v"],
    ["a secret with a line break, placed in a header value", "line1\nline2-SECRET", "X-Key: {{KEY}}"],
    ["a secret with a non-Latin-1 letter, placed in a header value", "tok\u03a9en-SECRET", "X-Key: {{KEY}}"],
  ])("%s", async (_why, secret, header) => {
    const r = await rig();
    saveSecret("KEY", secret, r.home);
    let message = "";
    try {
      // a placeholder in a header name is refused when the request is built; the others fail when it is sent
      const { action, text } = await approved(r, ["GET", "http://127.0.0.1:9/", "-H", header], ["KEY"]);
      await sendApproved(r.cfg, action, text, r.home);
    } catch (e) {
      message = e instanceof Error ? `${e.constructor.name}: ${e.message}` : String(e);
    }
    expect(message).not.toContain("SECRET");
    expect(message).not.toContain(secret.slice(0, 5));
  });
});

describe("a server that repeats the secret in a spelling nobody listed", () => {
  const secret = 'pa ss&"word/with+odd=chars-<tag>';
  it.each([
    ["hex in capital letters", (v: string) => Buffer.from(v).toString("hex").toUpperCase()],
    ["percent-encoded with lower case hex digits, as .NET writes it", (v: string) => encodeURIComponent(v).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())],
    ["JSON as Go writes it, with & < > as \\u escapes", (v: string) => v.replace(/[&<>]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).replaceAll('"', '\\"')],
  ])("%s", async (_why, encode) => {
    const r = await rig();
    saveSecret("KEY", secret, r.home);
    const port = await serve((h) => encode(String(h["x-key"])));
    const { action, text } = await approved(r, ["GET", `http://127.0.0.1:${port}/`, "-H", "X-Key: {{KEY}}"], ["KEY"]);
    const body = (await sendApproved(r.cfg, action, text, r.home)).body;
    expect(body).not.toContain(encode(secret));
    expect(body).not.toContain(encode(secret).slice(6, -6));
  });

  it("the answer cut at 1 MiB through the middle of the secret", async () => {
    const r = await rig();
    const token = "abcdefghijklmnop-SECRET-VALUE";
    saveSecret("KEY", token, r.home);
    const port = await serve((h) => "x".repeat(1024 * 1024 - 12) + String(h["x-key"]));
    const { action, text } = await approved(r, ["GET", `http://127.0.0.1:${port}/`, "-H", "X-Key: {{KEY}}"], ["KEY"]);
    const body = (await sendApproved(r.cfg, action, text, r.home)).body;
    expect(body.endsWith("abcdefghijkl"), "the first twelve letters of the secret are at the end of what the agent gets").toBe(false);
  });
});
