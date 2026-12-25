import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRefusals, saveRefusals } from "../src/state.js";
import { rig } from "./helpers.js";

// Round 2. A failing test means the attack worked.
const bundle = join(import.meta.dirname, "../dist/araxia.mjs");

/** Runs the shipped command with a pseudo-terminal as its standard input, the way any program can start one. */
function withPty(args: string[], home: string): number | null {
  const script = [
    "import os, pty, signal, sys",
    "pid, fd = pty.fork()",
    "if pid == 0:",
    `    os.execvpe('node', ['node', ${JSON.stringify(bundle)}, *${JSON.stringify(args)}], {**os.environ, 'ARAXIA_HOME': ${JSON.stringify(home)}, 'ARAXIA_OPEN': 'never'})`,
    "signal.signal(signal.SIGALRM, lambda *a: os.kill(pid, 9))",
    "signal.alarm(4)",
    "while True:",
    "    try:",
    "        if not os.read(fd, 4096): break",
    "    except OSError: break",
    "_, st = os.waitpid(pid, 0)",
    "sys.exit(os.waitstatus_to_exitcode(st))",
  ].join("\n");
  return spawnSync("python3", ["-I", "-c", script], { encoding: "utf8", timeout: 20_000 }).status;
}

describe("the rule that some commands need a person at a terminal", () => {
  it("control: without a terminal, resume is refused", async () => {
    const r = await rig();
    saveRefusals({ count: 0, pausedUntil: Date.now() + 3_600_000 }, r.home);
    const out = spawnSync("node", [bundle, "resume"], { env: { ...process.env, ARAXIA_HOME: r.home }, encoding: "utf8", input: "" });
    expect(out.status).toBe(4);
    expect(loadRefusals(r.home).pausedUntil).toBeGreaterThan(Date.now());
  });

  it("a program that opens its own pseudo-terminal cannot lift the pause after two refusals", async () => {
    const r = await rig();
    saveRefusals({ count: 0, pausedUntil: Date.now() + 3_600_000 }, r.home);
    withPty(["resume"], r.home);
    expect(loadRefusals(r.home).pausedUntil, "resume asks for a terminal and no approval, and any program can make a terminal").toBeGreaterThan(Date.now());
  });
});
