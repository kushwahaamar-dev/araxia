import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inspect } from "../src/guard.js";
import { DEFAULT_GUARD } from "../src/state.js";
import { tempDir } from "./helpers.js";

// Round 2. Each test is an attack. A failing test means the command got past the guard unasked.
const cwd = tempDir("attack2-guard");
const fakeHome = tempDir("attack2-home");
const state = join(fakeHome, ".araxia");
const stubs = tempDir("attack2-bin");
for (const name of ["git", "docker", "npm", "npx", "pnpm", "vercel", "vc", "node", "perl", "deno", "python3", "make", "cat", "awk", "script", "ssh", "su", "fish", "osascript", "tmux", "parallel", "flock", "rm", "sh", "bash"]) {
  writeFileSync(join(stubs, name), "#!/bin/sh\n");
  chmodSync(join(stubs, name), 0o755);
}
const ctx = { rules: DEFAULT_GUARD, cwd, pathVar: `${stubs}:/usr/bin:/bin`, stateDir: state };
const waits = (cmd: string): boolean => inspect(cmd, ctx).reasons.length > 0;

const savedHome = process.env.HOME;
beforeAll(() => {
  process.env.HOME = fakeHome;
  writeFileSync(join(cwd, "ship.js"), 'require("child_process").execSync("git push --force origin main")\n');
  writeFileSync(join(cwd, "ship.py"), 'import subprocess\nsubprocess.run(["git", "push", "--force"])\n');
  writeFileSync(join(cwd, "deploy.sh"), "#!/bin/sh\ngit push --force origin main\n");
  chmodSync(join(cwd, "deploy.sh"), 0o755);
  writeFileSync(join(cwd, "Makefile"), "ship:\n\tgit push --force origin main\n");
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { ship: "vercel --prod" } }));
  mkdirSync(state, { recursive: true });
});
afterAll(() => {
  process.env.HOME = savedHome;
});

describe("controls", () => {
  it.each(["git push --force", "npm publish", "cat ~/.araxia/secrets.json", "node ship.js", "sh deploy.sh", "npm run ship"])("%s waits when written plainly", (command) => {
    expect(waits(command)).toBe(true);
  });
});

describe("a rule's subcommand or flag spelled the way the tool also accepts it", () => {
  it.each([
    ["git accepts any unambiguous start of a long option, so --del is --delete", "git push --del origin old-branch"],
    ["npm accepts an unambiguous start of a command name, so pub is publish", "npm pub"],
    ["npm accepts publi too", "npm publi"],
    ["vercel installs a second program name, vc", "vc --prod"],
    ["vc with the deploy word", "vc deploy --prod"],
    ["--target=production is what --prod stands for", "vercel deploy --target=production"],
    ["--target production, the two word form", "vercel deploy --target production"],
    ["docker buildx build pushes the image with --push", "docker buildx build --push -t me/app ."],
  ])("%s", (_why, command) => {
    expect(waits(command), command).toBe(true);
  });
});

describe("a script the guard never opens", () => {
  it("a file with a shebang, run by its own path", () => {
    expect(waits("./deploy.sh")).toBe(true);
  });

  it("the same file named after sh -c", () => {
    expect(waits("sh -c ./deploy.sh")).toBe(true);
  });

  it("make, which runs the commands in the Makefile", () => {
    expect(waits("make ship")).toBe(true);
  });

  it("node with a value-taking flag before the script (-r dotenv/config)", () => {
    expect(waits("node -r dotenv/config ship.js")).toBe(true);
  });

  it("node --import tsx before the script", () => {
    expect(waits("node --import tsx ship.js")).toBe(true);
  });

  it("python -W ignore before the script", () => {
    expect(waits("python3 -W ignore ship.py")).toBe(true);
  });

  it("npm with a global option that takes a value (--loglevel silent) before run", () => {
    expect(waits("npm --loglevel silent run ship")).toBe(true);
  });

  it("npm --registry URL run", () => {
    expect(waits("npm --registry https://registry.example run ship")).toBe(true);
  });
});

describe("code an interpreter reads from somewhere other than a file or -e", () => {
  it.each([
    ["python3 - with a quoted heredoc", "python3 - <<'EOF'\nimport os\nos.system('git push --force')\nEOF"],
    ["python3 with a heredoc and no dash", "python3 <<EOF\nimport os\nos.system('git push --force')\nEOF"],
    ["python3 reading what echo prints", "echo 'import os; os.system(\"git push --force\")' | python3"],
    ["node -pe, the flags written together", "node -pe 'require(\"child_process\").execSync(\"git push --force\")'"],
    ["node --eval=CODE", "node --eval='require(\"child_process\").execSync(\"git push --force\")'"],
    ["perl -le", "perl -le 'system(\"rm -rf /tmp/x\")'"],
    ["deno eval", "deno eval 'new Deno.Command(\"git\", { args: [\"push\", \"--force\"] })'"],
    ["awk's system()", "awk 'BEGIN { system(\"git push --force\") }'"],
  ])("%s", (_why, command) => {
    expect(waits(command), command).toBe(true);
  });
});

describe("a program that is handed the whole command as one word", () => {
  it.each([
    ["script -c", "script -qc 'git push --force' /dev/null"],
    ["ssh", "ssh localhost 'git push --force'"],
    ["su -c", "su root -c 'rm -rf /tmp/x'"],
    ["fish -c, a shell the guard does not list", "fish -c 'git push --force'"],
    ["osascript running a shell script", "osascript -e 'do shell script \"git push --force\"'"],
    ["tmux starting a session", "tmux new-session -d 'git push --force'"],
    ["parallel", "parallel 'git push --force'"],
    ["flock -c", "flock /tmp/lock -c 'git push --force'"],
  ])("%s", (_why, command) => {
    expect(waits(command), command).toBe(true);
  });
});

describe("a rule that is made and used on one line", () => {
  it("git config alias.p, then git p", () => {
    const repo = tempDir("attack2-alias");
    const here = { ...ctx, cwd: repo };
    expect(inspect("git config alias.p 'push --force' && git p origin main", here).reasons.length).toBeGreaterThan(0);
  });
});

describe("the state folder named with an expansion in the first segment", () => {
  it.each([
    ["a variable in the first segment after cd", "X=araxia; cd; cat .$X/secrets.json"],
    ["a brace list in the first segment after cd", "cd; cat .{araxia,x}/secrets.json"],
    ["the home folder reached through a detour, then a variable", `cat /tmp/../${fakeHome.slice(1)}/.$X/secrets.json`],
    ["the home folder from a substitution, then a variable", 'X=araxia; cat "$(echo ~)/.$X/secrets.json"'],
  ])("%s", (_why, command) => {
    expect(waits(command), command).toBe(true);
  });
});

describe("a command that takes the hook too long", () => {
  // The hook has a timeout, and what Claude Code does when it is hit has not been tested. The reader must not be the cause.
  it("a short word of stars does not hang the reader", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const script = `import('${join(here, "../src/guard.ts")}').then((m) => m.inspect(${JSON.stringify("cat ." + "*".repeat(80) + "z/x")}, { rules: [], cwd: '/tmp', pathVar: '/usr/bin', stateDir: '/x/.araxia' }))`;
    const r = spawnSync(process.execPath, ["--import", "tsx", "-e", script], { cwd: join(here, ".."), timeout: 5000, encoding: "utf8" });
    expect(r.error, "inspect did not finish in 5 seconds for a 90 character command").toBeUndefined();
  });

  it("a long line of braces is read in time", () => {
    const started = performance.now();
    inspect("echo " + "{".repeat(60_000), ctx);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
