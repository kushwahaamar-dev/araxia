import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addHook, HOOK_MATCHER, hookEntry, installBundle } from "../src/claude.js";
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
