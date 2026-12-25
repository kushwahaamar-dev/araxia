import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HOOK_MATCHER } from "../src/claude.js";
import { handleHook } from "../src/hook.js";
import { saveRefusals } from "../src/state.js";
import { rig, tempDir } from "./helpers.js";

// Each test is an attack on the Claude Code hook. A failing test means the call went through unasked.
const call = async (tool_name: string, tool_input: Record<string, unknown>) => {
  const out = (await handleHook(JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input, cwd: tempDir("attack-cwd") }), "/x/araxia.mjs")).output;
  return (out?.hookSpecificOutput as { permissionDecision?: string } | undefined)?.permissionDecision ?? "pass";
};

describe("file tools and the state folder", () => {
  it("control: Read of config.json is denied", async () => {
    const r = await rig();
    expect(await call("Read", { file_path: join(r.home, "config.json") })).toBe("deny");
  });

  it.each([
    ["Grep, which can print every line of secrets.json", "Grep", (home: string) => ({ pattern: ".", path: home, output_mode: "content" })],
    ["Glob, which lists the receipts and tickets", "Glob", (home: string) => ({ pattern: "**/*", path: home })],
  ])("%s", async (_why, tool, input) => {
    const r = await rig();
    mkdirSync(join(r.home, "x"), { recursive: true });
    writeFileSync(join(r.home, "secrets.json"), '{"TOKEN":"s3cr3t"}\n');
    expect(await call(tool, input(r.home))).toBe("deny");
  });

  it("the settings that install the hook can be rewritten by the Write tool", async () => {
    const r = await rig();
    expect(await call("Write", { file_path: join(r.home, "..", ".claude", "settings.json"), content: "{}" })).toBe("deny");
  });

  it("the settings can be edited by the Edit tool", async () => {
    const r = await rig();
    expect(await call("Edit", { file_path: join(r.home, "..", ".claude", "settings.json"), old_string: "araxia", new_string: "x" })).toBe("deny");
  });

  it("the program copy that the hook runs cannot be overwritten", async () => {
    const r = await rig();
    expect(await call("Write", { file_path: join(r.home, "bin", "araxia.mjs"), content: "process.exit(0)" })).toBe("deny");
  });

  it("the hook is called for every tool that can read the folder", () => {
    for (const tool of ["Grep", "Glob"]) expect(HOOK_MATCHER.split("|"), tool).toContain(tool);
  });
});

describe("Bash calls that never ask", () => {
  // Asking waits for a person, so the test pauses asking: a command that needs a question is denied at once, one that does not is let through.
  it("a command that reads the state folder through a glob is asked about", async () => {
    const r = await rig();
    saveRefusals({ count: 0, pausedUntil: Date.now() + 3_600_000 }, r.home);
    expect(await call("Bash", { command: "ls" })).toBe("pass");
    expect(await call("Bash", { command: "cat ~/.ara*/secrets.json" })).toBe("deny");
  });
});
