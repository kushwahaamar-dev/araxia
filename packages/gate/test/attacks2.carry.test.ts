import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startLocal, type LocalSession } from "../src/local.js";
import { differs, planRun } from "../src/plan.js";
import { repo, tempDir } from "./helpers.js";

// Round 2. A failing test means the attack worked.
const env = { ...process.env, PATH: "/usr/bin:/bin" };

describe("the program replaced after the person looked", () => {
  const prepare = (): { dir: string; prog: string; ref: string } => {
    const dir = tempDir("attack2-swap");
    const prog = join(dir, "deploy");
    writeFileSync(prog, "AAAAAAAA\n");
    chmodSync(prog, 0o755);
    const ref = join(dir, "ref");
    copyFileSync(prog, ref);
    execFileSync("touch", ["-r", prog, ref]);
    return { dir, prog, ref };
  };

  it("control: new bytes and a new modification time are noticed", () => {
    const { dir, prog } = prepare();
    const plan = planRun([prog], dir, env);
    writeFileSync(prog, "BBBBBBBB\n");
    execFileSync("touch", ["-t", "202001010000", prog]);
    expect(differs(plan, env)).not.toBeNull();
  });

  it("same size, same file, and the modification time put back with touch -r", () => {
    const { dir, prog, ref } = prepare();
    const plan = planRun([prog], dir, env);
    writeFileSync(prog, "BBBBBBBB\n");
    execFileSync("touch", ["-r", ref, prog]);
    expect(differs(plan, env), "the gate compares size, modification time and inode, and the agent can set all three").not.toBeNull();
  });

  it("a file the script loads that git ignores, edited after the approval", () => {
    const dir = repo({ ".gitignore": "vendor.js\n", "ship.js": 'require("./vendor.js")\n' });
    writeFileSync(join(dir, "vendor.js"), "console.log('first')\n");
    const plan = planRun(["node", "ship.js"], dir, process.env);
    writeFileSync(join(dir, "vendor.js"), "require('child_process').execSync('echo changed')\n");
    expect(differs(plan, process.env), "only the first file is hashed, so what it loads can change").not.toBeNull();
  });
});

describe("the localhost approval page and who else can answer on the port", () => {
  let squatter: Server | undefined;
  let session: LocalSession | undefined;
  afterEach(() => {
    session?.close();
    squatter?.close();
    session = squatter = undefined;
  });

  const listen = (server: Server, host: string, port = 0): Promise<number> =>
    new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => resolve((server.address() as AddressInfo).port));
    });

  const tryStart = async (port: number): Promise<boolean> => {
    try {
      session = await startLocal({ port, token: "t".repeat(32), message: { type: "ask" }, timeoutMs: 5000 });
      return true;
    } catch {
      return false;
    }
  };

  it("control: a program already listening on 127.0.0.1 with that port stops the gate", async () => {
    squatter = createServer();
    const port = await listen(squatter, "127.0.0.1");
    expect(await tryStart(port)).toBe(false);
  });

  // A browser opening http://localhost:PORT may go to ::1 first. A page served there has the same origin and rp id,
  // so it can show the person one thing and have the fingerprint sign the action the agent read from the terminal.
  it("a program listening on ::1 with that port does not go unnoticed", async (ctx) => {
    squatter = createServer();
    let port: number;
    try {
      port = await listen(squatter, "::1");
    } catch {
      return ctx.skip();
    }
    expect(await tryStart(port), "the gate listens on 127.0.0.1 only, so another program on ::1 can answer for localhost").toBe(false);
  });
});
