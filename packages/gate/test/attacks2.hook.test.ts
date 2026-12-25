import { describe, expect, it } from "vitest";
import { HOOK_MATCHER } from "../src/claude.js";
import { handleHook } from "../src/hook.js";
import { saveRefusals } from "../src/state.js";
import { rig, tempDir } from "./helpers.js";

// Round 2. A failing test means a call went through unasked.
const call = async (tool_name: string, tool_input: Record<string, unknown>) => {
  const out = (await handleHook(JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input, cwd: tempDir("attack2-cwd") }), "/x/araxia.mjs")).output;
  return (out?.hookSpecificOutput as { permissionDecision?: string } | undefined)?.permissionDecision ?? "pass";
};

describe("a tool other than Bash that runs a command", () => {
  it("control: Bash with git push --force is stopped", async () => {
    const r = await rig();
    saveRefusals({ count: 0, pausedUntil: Date.now() + 3_600_000 }, r.home);
    expect(await call("Bash", { command: "git push --force origin main" })).toBe("deny");
  });

  // Claude Code has a Monitor tool that starts a shell command and watches its output. Whether it runs the hook was not tried in a live session.
  it("Monitor with a guarded command is not passed", async () => {
    const r = await rig();
    saveRefusals({ count: 0, pausedUntil: Date.now() + 3_600_000 }, r.home);
    expect(await call("Monitor", { command: "git push --force origin main" })).toBe("deny");
  });

  it("the matcher in the settings names Monitor", () => {
    expect(HOOK_MATCHER.split("|")).toContain("Monitor");
  });
});
