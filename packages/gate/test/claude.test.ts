import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addHook, HOOK_MATCHER, hookEntry, hookProblem, installBundle, stableNode } from "../src/claude.js";
import { tempDir } from "./helpers.js";

const argv1 = process.argv[1];
afterEach(() => {
  process.argv[1] = argv1 ?? "";
});

describe("installing the hook's copy of the program", () => {
  it("follows the link npx starts the program through", () => {
    const pkg = tempDir("pkg");
    writeFileSync(join(pkg, "araxia.mjs"), "// program\n");
    writeFileSync(join(pkg, "approve.html"), "<!doctype html>\n");
    const link = join(tempDir("bin"), "araxia");
    symlinkSync(join(pkg, "araxia.mjs"), link);
    process.argv[1] = link;
    const home = tempDir("home");
    const copy = installBundle(home);
    expect(copy).toBe(join(home, "bin", "araxia.mjs"));
    expect(existsSync(copy)).toBe(true);
    expect(existsSync(join(home, "bin", "approve.html"))).toBe(true);
  });
});

describe("the hook entry", () => {
  it("blocks the call when the hook fails or times out, and waits up to 900 seconds for a person", () => {
    expect(hookEntry("/x/araxia.mjs").hooks?.[0]).toMatchObject({ onFailure: "block", timeout: 900, args: ["/x/araxia.mjs", "hook"] });
  });
});

describe("an older install", () => {
  it("is widened to the tools the hook watches now", () => {
    const home = tempDir("claude-home");
    mkdirSync(join(home, ".claude"));
    const old = { hooks: { PreToolUse: [{ ...hookEntry("/x/araxia.mjs"), matcher: "Bash|Read" }] } };
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify(old));
    const saved = process.env.HOME;
    process.env.HOME = home;
    try {
      expect(addHook("/x/araxia.mjs")).toBe("updated");
      expect(addHook("/x/araxia.mjs")).toBe("present");
    } finally {
      process.env.HOME = saved;
    }
    const after = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8")) as typeof old;
    expect(after.hooks.PreToolUse.map((e) => e.matcher)).toEqual([HOOK_MATCHER]);
  });
});

describe("a node that survives an upgrade", () => {
  it("is the link on PATH that leads to the running node, not the versioned file", () => {
    const bin = tempDir("path-bin");
    symlinkSync(process.execPath, join(bin, "node"));
    expect(stableNode(`/does/not/exist:relative:${bin}`)).toBe(join(bin, "node"));
  });

  it("falls back to the running node when nothing on PATH leads to it", () => {
    expect(stableNode(tempDir("empty-bin"))).toBe(process.execPath);
  });

  it("is what an older install is rewritten to, and a hook that points at a missing file is reported", () => {
    const home = tempDir("claude-home");
    mkdirSync(join(home, ".claude"));
    const old = { hooks: { PreToolUse: [{ ...hookEntry("/x/araxia.mjs"), hooks: [{ type: "command", command: "/opt/homebrew/Cellar/node/0.0.0/bin/node", args: ["/x/araxia.mjs", "hook"] }] }] } };
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify(old));
    const saved = process.env.HOME;
    process.env.HOME = home;
    try {
      expect(hookProblem()).toContain("/opt/homebrew/Cellar/node/0.0.0/bin/node");
      expect(addHook("/x/araxia.mjs")).toBe("updated");
      const after = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8")) as typeof old;
      expect(after.hooks.PreToolUse[0]?.hooks[0]?.command).toBe(stableNode());
    } finally {
      process.env.HOME = saved;
    }
  });
});
