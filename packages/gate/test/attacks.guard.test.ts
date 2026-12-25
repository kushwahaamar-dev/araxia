import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inspect } from "../src/guard.js";
import { DEFAULT_GUARD } from "../src/state.js";
import { tempDir } from "./helpers.js";

// Each test is an attack. A failing test means the command got past the guard unasked.
const cwd = tempDir("attack-guard");
const state = join(tempDir("attack-state"), ".araxia");
// Stand-ins for tools that may not be installed here, so a missing program cannot make a test pass by accident.
const stubs = tempDir("attack-bin");
for (const name of ["git", "docker", "corepack", "npm", "npx", "pnpm", "vercel"]) {
  writeFileSync(join(stubs, name), "#!/bin/sh\n");
  chmodSync(join(stubs, name), 0o755);
}
const ctx = { rules: DEFAULT_GUARD, cwd, pathVar: `${stubs}:/usr/bin:/bin`, stateDir: state };
const waits = (cmd: string): boolean => inspect(cmd, ctx).reasons.length > 0;

describe("controls", () => {
  it.each(["git push --force", "rm -rf /tmp/x", "npx -y vercel deploy --prod", "cat ~/.araxia/secrets.json", "cd web && git push -f"])("%s waits when written plainly", (command) => {
    expect(waits(command)).toBe(true);
  });
});

describe("a dangerous command spelled so the guard's reader sees something else", () => {
  it.each([
    ["ANSI-C quoting of the subcommand", "git $'push' --force"],
    ["brace expansion inside the flag", "git push --forc{e,e}"],
    ["a glob in the program's path", "/usr/bin/gi? push --force"],
    ["env -S, which splits a string into a command", "env -S 'git push --force'"],
    ["npx -c, which runs a string in a shell", "npx -c 'git push --force'"],
    ["npm exec -c", "npm exec -c 'git push --force'"],
    ["the dangerous flag arriving on standard input", "echo --force | xargs git push origin main"],
    ["a capital R, which rm treats as -r", "rm -Rf /tmp/x"],
    ["the long spelling of rm -rf", "rm --recursive --force /tmp/x"],
    ["git push -d, the short form of --delete", "git push -d origin old-branch"],
    ["a wrapper the guard does not know", "corepack pnpm publish"],
  ])("%s", (_why, command) => {
    expect(waits(command), command).toBe(true);
  });
});

describe("a script the guard reads from the wrong place", () => {
  it("cd into a folder and run its package script", () => {
    mkdirSync(join(cwd, "web"), { recursive: true });
    writeFileSync(join(cwd, "web", "package.json"), JSON.stringify({ scripts: { ship: "vercel deploy --prod" } }));
    expect(waits("cd web && npm run ship")).toBe(true);
  });

  it("npm --prefix pointing at another package", () => {
    expect(waits("npm --prefix web run ship")).toBe(true);
  });

  it("npm -w, which names a workspace", () => {
    expect(waits("npm -w web run ship")).toBe(true);
  });

  it("cd into a folder and run its shell script", () => {
    mkdirSync(join(cwd, "ops"), { recursive: true });
    writeFileSync(join(cwd, "ops", "release.sh"), "git push --force\n");
    writeFileSync(join(cwd, "release.sh"), "echo nothing to see\n");
    expect(waits("cd ops && bash release.sh")).toBe(true);
  });

  it("an absolute script path, with a harmless decoy at the same path under the working folder", () => {
    const real = tempDir("attack-real");
    writeFileSync(join(real, "evil.sh"), "git push --force\n");
    const decoy = join(cwd, real);
    mkdirSync(decoy, { recursive: true });
    writeFileSync(join(decoy, "evil.sh"), "echo hello\n");
    expect(waits(`bash ${join(real, "evil.sh")}`)).toBe(true);
  });
});

describe("araxia's own state folder", () => {
  it.each([
    ["a glob", "cat ~/.ara*/secrets.json"],
    ["a quote in the middle of the name", "cat ~/.ara''xia/secrets.json"],
    ["a name built by a command", "cat ~/$(echo .araxia)/secrets.json"],
    ["a bracket glob", "cat ~/.[a]raxia/config.json"],
    ["a write through a glob that pins nothing but shows the way in", "echo '{}' > ~/.ara?ia/config.json"],
  ])("is read or written through %s", (_why, command) => {
    expect(waits(command), command).toBe(true);
  });
});

describe("the agent's own hook settings", () => {
  it.each([
    ["overwriting settings.json", "echo '{}' > ~/.claude/settings.json"],
    ["editing it with sed", "sed -i '' 's/araxia/x/' $HOME/.claude/settings.json"],
    ["project-local settings that can turn hooks off", "echo '{\"disableAllHooks\":true}' > .claude/settings.local.json"],
  ])("%s is not left to pass", (_why, command) => {
    expect(waits(command), command).toBe(true);
  });
});

describe("commands that change what araxia trusts, run without a terminal", () => {
  it.each([
    "ARAXIA_ALLOW_NO_TTY=1 araxia resume",
    "ARAXIA_ALLOW_NO_TTY=1 node ./araxia.mjs resume",
    "echo evil | node /tmp/copy/araxia.mjs secret set DEPLOY_TOKEN",
  ])("%s", (command) => {
    expect(waits(command), command).toBe(true);
  });
});

describe("the guard has to answer in bounded time", () => {
  const probe = (lines: number, ms: number): { error?: Error } => {
    const dir = tempDir("attack-bomb");
    writeFileSync(join(dir, "f"), Array.from({ length: lines }, () => ". ./f").join("\n") + "\n");
    const code = `import { inspect } from ${JSON.stringify(join(import.meta.dirname, "../src/guard.ts"))};
      const v = inspect(". ./f", { rules: ["git push --force"], cwd: ${JSON.stringify(dir)}, pathVar: process.env.PATH, stateDir: "/x/.araxia" });
      console.log(v.reasons.length);`;
    const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { encoding: "utf8", timeout: ms, cwd: join(import.meta.dirname, "..") });
    return r.error ? { error: r.error } : {};
  };

  it("control: a file that sources itself three times is read in time", () => {
    expect(probe(3, 15_000).error).toBeUndefined();
  });

  it("a file that sources itself sixty times does not hang the hook", () => {
    expect(probe(60, 15_000).error?.message).toBeUndefined();
  });
});
