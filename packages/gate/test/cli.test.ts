import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { saveRefusals } from "../src/state.js";
import { approvedTicket, rig, tempDir } from "./helpers.js";

const bundle = join(import.meta.dirname, "../dist/araxia.mjs");

function araxia(args: string[], env: Record<string, string>, input = ""): { code: number | null; out: string; err: string } {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("ARAXIA_")));
  const r = spawnSync("node", [bundle, ...args], { env: { ...clean, ARAXIA_OPEN: "never", ...env }, input, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

// What Claude Code sends to a PreToolUse command hook for a Bash call.
const claudeJson = (command: string, cwd: string): string =>
  JSON.stringify({
    session_id: "7d1c5e0a",
    transcript_path: "/tmp/does-not-matter.jsonl",
    cwd,
    permission_mode: "default",
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command, description: "Run it", timeout: 120000 },
    tool_use_id: "toolu_01XYZ",
  });

describe("the command line", () => {
  it("refuses setup when nobody is at a terminal", () => {
    const home = join(tempDir("cli"), ".araxia");
    const r = araxia(["setup"], { ARAXIA_HOME: home });
    expect(r.code).toBe(4);
    expect(r.err).toMatch(/needs a person at a terminal/);
  });

  it("says plainly that it is not set up", () => {
    const r = araxia(["run", "--", "echo", "x"], { ARAXIA_HOME: join(tempDir("cli"), ".araxia") });
    expect(r.code).toBe(4);
    expect(r.err).toMatch(/not set up/);
  });

  it("will not take a secret from the command line", () => {
    const rig_ = join(tempDir("cli"), ".araxia");
    const r = araxia(["secret", "set", "TOKEN"], { ARAXIA_HOME: rig_ }, "abc123\n");
    expect(r.code).toBe(0);
    expect(araxia(["secret", "list"], { ARAXIA_HOME: rig_ }).out.trim()).toBe("TOKEN");
    expect(r.out + r.err).not.toContain("abc123");
  });

  it("reports a receipt that is not one", async () => {
    const r = await rig();
    const out = araxia(["verify", "not-a-receipt"], { ARAXIA_HOME: r.home });
    expect(out.code).toBe(1);
    expect(out.err).toMatch(/FAIL format/);
    expect(out.err).toMatch(/does not prove/);
  });
});

describe("presence setting", () => {
  it("turns on freely and needs a person at a terminal to turn off", async () => {
    const r = await rig();
    const env = { ARAXIA_HOME: r.home };
    expect(araxia(["presence", "required"], env).code).toBe(0);
    expect(araxia(["status"], env).err).toMatch(/Presence: required/);
    const off = araxia(["presence", "off"], env);
    expect(off.code).toBe(4);
    expect(off.err).toMatch(/needs a person at a terminal/);
    expect(araxia(["status"], env).err).toMatch(/Presence: required/);
  });
});

describe("export for the /verify page", () => {
  it("prints the receipt with the pinned key it was signed by, and refuses one signed by a key that is not pinned", async () => {
    const r = await rig();
    const ticket = await approvedTicket(r, ["echo", "hi"], tempDir("cwd"));
    const out = araxia(["export", ticket.receipt], { ARAXIA_HOME: r.home });
    expect(out.code).toBe(0);
    const file = JSON.parse(out.out) as { receipt: string; pinned: { credentialId: string }; rpId: string; origin: string };
    expect(file.receipt).toBe(ticket.receipt);
    expect(file.pinned.credentialId).toBe(r.cfg.keys[0]?.key.credentialId);
    expect(file.rpId).toBe("araxia.test");
    const other = await rig();
    const stranger = araxia(["export", ticket.receipt], { ARAXIA_HOME: other.home });
    expect(stranger.code).toBe(4);
    expect(stranger.err).toMatch(/not signed by a key pinned/);
    expect(araxia(["export", "nonsense"], { ARAXIA_HOME: r.home }).err).toMatch(/not a receipt/);
  });
});

describe("the hook, driven with the JSON Claude Code sends", () => {
  it("lets ordinary commands through with no output", async () => {
    const r = await rig();
    for (const c of ["ls -la", "git status", "npm test", "cat package.json"]) {
      const out = araxia(["hook"], { ARAXIA_HOME: r.home }, claudeJson(c, tempDir("cwd")));
      expect([out.code, out.out]).toEqual([0, ""]);
    }
  });

  it("ignores tools it has no opinion on", async () => {
    const r = await rig();
    const input = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: { url: "https://example.com" }, cwd: "/tmp" });
    expect(araxia(["hook"], { ARAXIA_HOME: r.home }, input).out).toBe("");
  });

  it("blocks when it cannot read its input, or has no config", async () => {
    const r = await rig();
    const garbled = JSON.parse(araxia(["hook"], { ARAXIA_HOME: r.home }, "{nope").out) as { hookSpecificOutput: { permissionDecision: string } };
    expect(garbled.hookSpecificOutput.permissionDecision).toBe("deny");
    const none = JSON.parse(araxia(["hook"], { ARAXIA_HOME: join(tempDir("empty"), ".araxia") }, claudeJson("ls", "/tmp")).out) as { hookSpecificOutput: { permissionDecisionReason: string } };
    expect(none.hookSpecificOutput.permissionDecisionReason).toMatch(/not set up/);
  });

  it("denies at once while asking is paused, without opening anything", async () => {
    const r = await rig();
    saveRefusals({ count: 0, pausedUntil: Date.now() + 60_000 }, r.home);
    const out = JSON.parse(araxia(["hook"], { ARAXIA_HOME: r.home }, claudeJson("git push --force origin main", tempDir("cwd"))).out) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(out.hookSpecificOutput.permissionDecisionReason).toMatch(/paused/);
  });

  it("keeps file tools out of the state folder, including by symlink and by a new file's name", async () => {
    const r = await rig();
    const link = join(tempDir("lnk"), "sneaky");
    const { symlinkSync } = await import("node:fs");
    symlinkSync(r.home, link);
    mkdirSync(join(r.home, "bin"), { recursive: true });
    writeFileSync(join(r.home, "bin", "x"), "");
    for (const path of [join(r.home, "config.json"), join(r.home, "new-file"), join(link, "config.json")]) {
      const input = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: path, content: "x" }, cwd: "/tmp" });
      const out = JSON.parse(araxia(["hook"], { ARAXIA_HOME: r.home }, input).out) as { hookSpecificOutput: { permissionDecision: string } };
      expect(out.hookSpecificOutput.permissionDecision, path).toBe("deny");
    }
  });
});
