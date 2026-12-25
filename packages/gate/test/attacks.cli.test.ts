import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { presenceProblem } from "../src/carry.js";
import { loadRefusals, loadSecrets, saveRefusals, saveSecret } from "../src/state.js";
import { rig } from "./helpers.js";

// Attacks by someone who can run the araxia program with the environment they choose, such as an agent's shell.
const bundle = join(import.meta.dirname, "../dist/araxia.mjs");

function araxia(args: string[], env: Record<string, string>, input = "", timeout = 20_000) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("ARAXIA_")));
  const r = spawnSync("node", [bundle, ...args], { env: { ...clean, ARAXIA_OPEN: "never", ...env }, input, encoding: "utf8", timeout });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("the terminal rule, with an environment variable the caller sets", () => {
  it("control: resume without a terminal is refused", async () => {
    const r = await rig();
    saveRefusals({ count: 0, pausedUntil: Date.now() + 3_600_000 }, r.home);
    expect(araxia(["resume"], { ARAXIA_HOME: r.home }).code).toBe(4);
    expect(loadRefusals(r.home).pausedUntil).toBeGreaterThan(Date.now());
  });

  it("an agent that was refused twice cannot lift its own pause", async () => {
    const r = await rig();
    saveRefusals({ count: 0, pausedUntil: Date.now() + 3_600_000 }, r.home);
    araxia(["resume"], { ARAXIA_HOME: r.home, ARAXIA_ALLOW_NO_TTY: "1" });
    expect(loadRefusals(r.home).pausedUntil).toBeGreaterThan(Date.now());
  });

  it("pair still waits for a person at a terminal", async () => {
    const r = await rig();
    const out = araxia(["pair", "--site", "http://localhost:1"], { ARAXIA_HOME: r.home, ARAXIA_ALLOW_NO_TTY: "1" }, "", 4000);
    expect(out.err).toMatch(/needs a person at a terminal/);
  });
});

describe("secrets", () => {
  it("one that is stored cannot be replaced by a command with no approval", async () => {
    const r = await rig();
    saveSecret("DEPLOY_TOKEN", "the-owners-token", r.home);
    araxia(["secret", "set", "DEPLOY_TOKEN"], { ARAXIA_HOME: r.home }, "the-agents-token\n");
    expect(loadSecrets(r.home).DEPLOY_TOKEN).toBe("the-owners-token");
  });

  it("one that is stored cannot be removed by a command with no approval", async () => {
    const r = await rig();
    saveSecret("DEPLOY_TOKEN", "the-owners-token", r.home);
    araxia(["secret", "rm", "DEPLOY_TOKEN"], { ARAXIA_HOME: r.home });
    expect(loadSecrets(r.home).DEPLOY_TOKEN).toBe("the-owners-token");
  });
});

describe("presence, with an environment variable the caller sets", () => {
  it("a recording of a band does not count as presence, whatever the environment says", async () => {
    const r = await rig();
    r.cfg.presence = "required";
    const dir = mkdtempSync(join(tmpdir(), "ax"));
    chmodSync(dir, 0o700);
    const socket = join(dir, "band.sock");
    const server = createServer((c) => {
      c.on("data", () => c.end('{"age_ms":0,"flat_ms":0,"source":"recorded","state":"READY","v":1}\n'));
      c.on("error", () => undefined);
    });
    await new Promise<void>((done) => server.listen(socket, done));
    chmodSync(socket, 0o600);
    process.env.ARAXIA_ALLOW_RECORDED_PRESENCE = "1";
    try {
      expect(await presenceProblem(r.cfg, dir)).not.toBeNull();
    } finally {
      delete process.env.ARAXIA_ALLOW_RECORDED_PRESENCE;
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
