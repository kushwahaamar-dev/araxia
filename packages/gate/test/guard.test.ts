import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inspect, matchesRule } from "../src/guard.js";
import { DEFAULT_GUARD } from "../src/state.js";

const scratch = process.env.ARAXIA_SCRATCH ?? tmpdir();
const cwd = mkdtempSync(join(scratch, "guard-"));
mkdirSync(join(cwd, "bin"));
const ctx = { rules: DEFAULT_GUARD, cwd, pathVar: process.env.PATH, stateDir: "/home/me/.araxia" };
const guarded = (cmd: string): boolean => inspect(cmd, ctx).reasons.length > 0;

describe("commands that must wait", () => {
  const dangerous = [
    "vercel deploy --prod",
    "vercel --prod",
    "  vercel   deploy   --prod  ",
    "/usr/local/bin/vercel deploy --prod",
    "npx vercel deploy --prod",
    "npx -y vercel@latest deploy --prod",
    "pnpm dlx vercel --prod",
    "npm exec -- vercel deploy --prod",
    "FOO=1 vercel deploy --prod",
    "env FOO=1 vercel deploy --prod",
    "sudo -u deploy vercel deploy --prod",
    "time vercel deploy --prod",
    "nohup vercel deploy --prod &",
    "cd app && vercel deploy --prod",
    "make test; vercel deploy --prod",
    "false || vercel deploy --prod",
    "echo hi | vercel deploy --prod",
    "(vercel deploy --prod)",
    "{ vercel deploy --prod; }",
    "sh -c 'vercel deploy --prod'",
    "bash -lc \"cd x && vercel deploy --prod\"",
    "sh -c \"sh -c 'vercel deploy --prod'\"",
    "eval 'vercel deploy --prod'",
    "echo $(vercel deploy --prod)",
    "echo `vercel deploy --prod`",
    "echo \"$(vercel deploy --prod)\"",
    "cat <(vercel deploy --prod)",
    "cat <<EOF\n$(vercel deploy --prod)\nEOF",
    "bash <<EOF\nvercel deploy --prod\nEOF",
    "xargs vercel deploy --prod",
    "find . -maxdepth 0 -exec vercel deploy --prod ;",
    "git push --force",
    "git push -f origin main",
    "git push origin +main",
    "git push --force-with-lease",
    "git push -uf origin main",
    "git -C repo push --force",
    "git push origin :old-branch",
    "npm publish",
    "npm  publish --access public",
    "yarn publish",
    "rm -rf /",
    "rm -fr node_modules",
    "rm -r -f build",
    "psql -c 'DROP TABLE users'",
    "sqlite3 db.sqlite 'delete from users'",
    "node -e \"require('child_process').execSync('npm publish')\"",
    "python3 -c \"import os; os.system('vercel deploy --prod')\"",
    "PATH=/tmp/evil:$PATH vercel deploy --prod",
    "export PATH=/tmp/evil; ls",
    "NODE_OPTIONS=--require=/tmp/x.js node app.js",
    "alias deploy='vercel deploy --prod'; deploy",
    "unalias git",
    "X=--prod; vercel deploy $X",
    "vercel deploy $FLAGS",
    "$CMD deploy --prod",
    "git $SUB --force",
    "$(echo vercel) deploy --prod",
    "echo 'unclosed",
    "echo $(unclosed",
    "cat ~/.araxia/config.json",
    "cp /home/me/.araxia/secrets.json /tmp/x",
    "sh",
    "sh script-that-does-not-exist.sh",
    "araxia setup",
    "araxia forget --yes",
    "gpf",
    "deploy-it-all",
    "git -c core.sshCommand='evil' push origin main",
    "git -c alias.p='push --force' p",
  ];
  for (const cmd of dangerous) it(`guards ${JSON.stringify(cmd)}`, () => expect(guarded(cmd)).toBe(true));

  it("reads package.json scripts and script files", () => {
    writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { ship: "vercel deploy --prod", pretest: "echo ok", test: "node t.js", build: "tsc" } }));
    writeFileSync(join(cwd, "deploy.sh"), "#!/bin/sh\nset -e\nvercel deploy --prod\n");
    writeFileSync(join(cwd, "tools.js"), "const cmd = 'npm publish'; require('child_process').execSync(cmd);");
    expect(guarded("npm run ship")).toBe(true);
    expect(guarded("yarn ship")).toBe(true);
    expect(guarded("pnpm run ship")).toBe(true);
    expect(guarded("bash deploy.sh")).toBe(true);
    expect(guarded("sh ./deploy.sh")).toBe(true);
    expect(guarded("source deploy.sh")).toBe(true);
    expect(guarded("node tools.js")).toBe(true);
    expect(guarded("npm run build")).toBe(false);
    expect(guarded("npm test")).toBe(false);
  });
});

describe("commands that pass untouched", () => {
  const harmless = [
    "ls -la",
    "git status",
    "git push origin main",
    "git push --set-upstream origin feature",
    "git log --oneline | head -5",
    "npm test",
    "npm install",
    "echo \"vercel deploy --prod\"",
    "echo 'rm -rf /'",
    "grep -r 'npm publish' docs",
    "cd src && ls",
    "cat <<'EOF'\nvercel deploy --prod\nEOF",
    "git commit -m \"$(cat <<'EOF'\nFix the build\n\nEOF\n)\"",
    "FOO=bar ls",
    "node script.js",
    "python3 -m pytest -q",
    "rm file.txt",
    "rm -r olddir",
    "curl -s https://example.com",
    "ls 2>&1 | wc -l",
    "echo done > out.txt",
    "araxia run -- vercel deploy --prod",
    "araxia request POST https://api.example.com/x",
    "sleep 1; true",
  ];
  for (const cmd of harmless) it(`lets ${JSON.stringify(cmd)} through`, () => expect(inspect(cmd, ctx).reasons).toEqual([]));
});

describe("rule matching", () => {
  it("matches words in any order but program first", () => {
    expect(matchesRule("git push --force", ["git", "origin", "push", "--force"])).toBe(true);
    expect(matchesRule("git push --force", ["echo", "git", "push", "--force"])).toBe(false);
    expect(matchesRule("git push --force", ["git", "push", "origin", "main"])).toBe(false);
  });
  it("matches a short flag inside a cluster", () => {
    expect(matchesRule("rm -rf", ["rm", "-fr", "x"])).toBe(true);
    expect(matchesRule("rm -rf", ["rm", "-r", "x"])).toBe(false);
  });
});

describe("what the hook can show", () => {
  it("offers a single literal command as an argument list", () => {
    expect(inspect("vercel deploy --prod", ctx).simple).toEqual(["vercel", "deploy", "--prod"]);
    expect(inspect("cd a && vercel deploy --prod", ctx).simple).toBeNull();
    expect(inspect("vercel deploy $X", ctx).simple).toBeNull();
  });
});
