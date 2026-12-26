import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withAskLock } from "../src/lock.js";
import { appendLog, claimNonce, ensureState, readLog, unfinishedClaims, updateConfig, requireConfig } from "../src/state.js";
import { rig, tempDir } from "./helpers.js";

const NONCE = "A".repeat(43);

describe("nonce claims", () => {
  it("lets exactly one of many separate processes claim a nonce", async () => {
    const r = await rig();
    const script = `import { claimNonce } from "${join(import.meta.dirname, "../src/state.ts")}"; process.stdout.write(String(claimNonce(process.argv[1], process.env.ARAXIA_HOME)));`;
    const tsx = join(import.meta.dirname, "../../../node_modules/.bin/tsx");
    const results = await Promise.all(
      Array.from({ length: 12 }, () => new Promise<string>((resolve) => {
        const p = spawn(tsx, ["--eval", script, NONCE.replace("A", "B")], { env: { ...process.env, ARAXIA_HOME: r.home } });
        let out = "";
        p.stdout.on("data", (d: Buffer) => (out += d.toString()));
        p.on("close", () => resolve(out));
      })),
    );
    expect(results.filter((x) => x === "true")).toHaveLength(1);
    expect(results.filter((x) => x === "false")).toHaveLength(11);
  });
  it("keeps a claim forever, so a crash after claiming spends the approval", async () => {
    const r = await rig();
    expect(claimNonce(NONCE, r.home)).toBe(true);
    appendLog({ event: "ran", nonce: NONCE }, r.home);
    expect(unfinishedClaims(r.home)).toEqual([NONCE]);
    appendLog({ event: "finished", nonce: NONCE }, r.home);
    expect(unfinishedClaims(r.home)).toEqual([]);
    expect(claimNonce(NONCE, r.home)).toBe(false);
  });
  it("refuses names that are not nonces, so a claim cannot escape the folder", async () => {
    const r = await rig();
    expect(() => claimNonce("../../etc/passwd", r.home)).toThrow();
  });
});

describe("state folder", () => {
  it("is private to the user", async () => {
    const r = await rig();
    const { statSync } = await import("node:fs");
    expect(statSync(r.home).mode & 0o077).toBe(0);
    expect(statSync(join(r.home, "config.json")).mode & 0o077).toBe(0);
  });
  it("repairs a folder that others could read", async () => {
    const dir = join(tempDir("loose"), ".araxia");
    mkdirSync(dir, { mode: 0o755 });
    ensureState(dir);
    const { statSync } = await import("node:fs");
    expect(statSync(dir).mode & 0o077).toBe(0);
  });
  it("does not lose changes when many processes update the config at once", async () => {
    const r = await rig();
    const script = `import { updateConfig } from "${join(import.meta.dirname, "../src/state.ts")}";
      for (let k = 0; k < 80; k++) updateConfig((c) => { c.guard.push(process.argv[1] + "." + k); }, process.env.ARAXIA_HOME);`;
    const tsx = join(import.meta.dirname, "../../../node_modules/.bin/tsx");
    const ends = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        new Promise<string>((resolve) => {
          const child = spawn(tsx, ["--eval", script, `rule${i}`], { env: { ...process.env, ARAXIA_HOME: r.home } });
          let err = "";
          child.stderr.on("data", (d) => (err += String(d)));
          child.on("close", (code) => resolve(code === 0 ? "ok" : err));
        }),
      ),
    );
    expect(ends).toEqual(Array(8).fill("ok"));
    const guard = new Set(requireConfig(r.home).guard);
    for (let i = 0; i < 8; i++) for (let k = 0; k < 80; k++) expect(guard).toContain(`rule${i}.${k}`);
  }, 30_000);
  it("logs one line per event", async () => {
    const r = await rig();
    appendLog({ event: "asked", summary: "x" }, r.home);
    expect(readLog(r.home).map((e) => e.event)).toEqual(["asked"]);
  });
});

describe("one question at a time", () => {
  it("runs two askers one after the other", async () => {
    const r = await rig();
    const order: string[] = [];
    const slow = async (name: string): Promise<void> => {
      await withAskLock(r.home, 5000, 5000, async () => {
        order.push(`${name} start`);
        await new Promise((res) => setTimeout(res, 150));
        order.push(`${name} end`);
      });
    };
    await Promise.all([slow("a"), slow("b"), slow("c")]);
    for (let i = 0; i < 6; i += 2) expect(order[i]!.split(" ")[0]).toBe(order[i + 1]!.split(" ")[0]);
  });
  it("takes over a lock whose owner is gone", async () => {
    const r = await rig();
    const lock = join(r.home, "ask.lock");
    mkdirSync(lock);
    writeFileSync(join(lock, "owner.json"), JSON.stringify({ pid: 2 ** 22 + 12345 }));
    expect(await withAskLock(r.home, 2000, 60_000, () => Promise.resolve("got it"))).toBe("got it");
  });
  it("takes over a lock held for too long, and gives up waiting for a live one", async () => {
    const r = await rig();
    const lock = join(r.home, "ask.lock");
    mkdirSync(lock);
    writeFileSync(join(lock, "owner.json"), JSON.stringify({ pid: process.pid }));
    expect(await withAskLock(r.home, 300, 60_000, () => Promise.resolve("no"))).toBe("busy");
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(lock, old, old);
    expect(await withAskLock(r.home, 300, 60_000, () => Promise.resolve("yes"))).toBe("yes");
  });
});

describe("lock files", () => {
  it("leaves nothing behind after a config update", async () => {
    const r = await rig();
    updateConfig(() => undefined, r.home);
    updateConfig(() => undefined, r.home);
    expect(readdirSync(r.home).filter((f) => f.startsWith("config.lock"))).toEqual([]);
  });
});
