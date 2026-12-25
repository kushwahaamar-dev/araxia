import { afterEach, describe, expect, it } from "vitest";
import { open, openMailbox, seal, utf8, fromUtf8, newSecret, type Mailbox } from "@araxia/core";
import { httpBox, MAX_MESSAGE } from "../src/box.js";
import { startMemoryBox, type MemoryBox } from "../src/memory-box.js";

let box: MemoryBox | undefined;
afterEach(() => box?.close());

async function setup(port: number): Promise<{ m: Mailbox; client: ReturnType<typeof httpBox> }> {
  box = await startMemoryBox(port);
  return { m: await openMailbox(newSecret()), client: httpBox(box.url) };
}

describe("mailbox client against the in-memory server", () => {
  it("stores a message once, and only sealed bytes", async () => {
    const { m, client } = await setup(0);
    const sealed = await seal(m, "to-phone", 0, utf8('{"command":"vercel deploy --prod"}'));
    await client.put(m.id, 0, sealed);
    await expect(client.put(m.id, 0, sealed)).rejects.toThrow(/already holds/);
    const got = await client.get(m.id, 0, 0);
    expect(fromUtf8(await open(m, "to-phone", 0, got!))).toContain("vercel");
    const held = Buffer.concat(box!.held().map(([, v]) => Buffer.from(v))).toString("latin1");
    expect(held).not.toContain("vercel");
    expect(box!.held()[0]![0]).not.toContain("vercel");
  });

  it("long-polls until a message arrives", async () => {
    const { m, client } = await setup(0);
    const waiting = client.get(m.id, 1, 5);
    setTimeout(() => void client.put(m.id, 1, new Uint8Array(40)), 200);
    expect((await waiting)?.length).toBe(40);
    expect(await client.get(m.id, 9, 0)).toBeNull();
  });

  it("refuses messages over 32 kB and forgets them after 15 minutes", async () => {
    const { m, client } = await setup(0);
    await expect(client.put(m.id, 0, new Uint8Array(MAX_MESSAGE + 1))).rejects.toThrow();
    await client.put(m.id, 0, new Uint8Array(MAX_MESSAGE));
    box!.advance(15 * 60 * 1000 + 1000);
    expect(await client.get(m.id, 0, 0)).toBeNull();
    await client.put(m.id, 0, new Uint8Array(20));
  });
});

describe("a hostile mailbox", () => {
  it("cannot make one message pass for another: direction, number and mailbox are bound in", async () => {
    const m = await openMailbox(newSecret());
    const other = await openMailbox(newSecret());
    const sealed = await seal(m, "to-gate", 5, utf8("approved"));
    await expect(open(m, "to-gate", 7, sealed)).rejects.toThrow();
    await expect(open(m, "to-phone", 5, sealed)).rejects.toThrow();
    await expect(open(other, "to-gate", 5, sealed)).rejects.toThrow();
    const flipped = new Uint8Array(sealed);
    flipped[20] = flipped[20]! ^ 1;
    await expect(open(m, "to-gate", 5, flipped)).rejects.toThrow();
    expect(fromUtf8(await open(m, "to-gate", 5, sealed))).toBe("approved");
  });

  it("is not trusted for size: an oversized answer is rejected by the client", async () => {
    const { createServer } = await import("node:http");
    const evil = createServer((_q, res) => void res.writeHead(200).end(Buffer.alloc(MAX_MESSAGE + 1000)));
    await new Promise<void>((r) => evil.listen(0, "127.0.0.1", r));
    await expect(httpBox(`http://127.0.0.1:${(evil.address() as import("node:net").AddressInfo).port}`).get("x".repeat(22), 0, 0)).rejects.toThrow(/too large/);
    evil.close();
  });
});
