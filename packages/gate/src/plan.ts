import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import type { RunAction } from "@araxia/core";
import { readProgramArgs } from "./interp.js";

export class PlanError extends Error {}

const sha = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

const GIT_CANDIDATES = ["/usr/bin/git", "/opt/homebrew/bin/git", "/usr/local/bin/git"];
const MAX_DIRTY = 200;
const MAX_HASHED_BYTES = 64 * 1024 * 1024;

/** Variables that make a program load or trust something other than what was approved. */
export const SCRUBBED_ENV = [
  "NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "LD_PRELOAD", "LD_LIBRARY_PATH", "LD_AUDIT",
  "PYTHONSTARTUP", "PYTHONPATH", "PYTHONHOME", "PYTHONINSPECT", "RUBYOPT", "RUBYLIB", "PERL5OPT", "PERL5LIB",
  "BASH_ENV", "ENV", "PROMPT_COMMAND", "IFS", "CDPATH", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "CLASSPATH",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "CURL_CA_BUNDLE", "REQUESTS_CA_BUNDLE",
];
const SCRUBBED_PREFIXES = ["DYLD_", "GIT_", "npm_config_", "NPM_CONFIG_"];

export function isScrubbed(name: string): boolean {
  return SCRUBBED_ENV.includes(name) || SCRUBBED_PREFIXES.some((p) => name.startsWith(p));
}

/** The environment the approved command gets: the caller's, minus the variables above and minus relative PATH entries. */
export function cleanEnv(env: NodeJS.ProcessEnv): { env: NodeJS.ProcessEnv; removed: string[] } {
  const out: NodeJS.ProcessEnv = {};
  const removed: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (isScrubbed(k)) removed.push(k);
    else out[k] = v;
  }
  if (out.PATH !== undefined) {
    const kept = out.PATH.split(delimiter).filter((p) => isAbsolute(p));
    if (kept.length !== out.PATH.split(delimiter).length) removed.push("relative PATH entries");
    out.PATH = kept.join(delimiter);
  }
  return { env: out, removed };
}

function gitPath(): string | null {
  return GIT_CANDIDATES.find((p) => existsSync(p)) ?? null;
}

function git(cwd: string, args: string[]): { ok: boolean; out: string } {
  const bin = gitPath();
  if (!bin) return { ok: false, out: "" };
  // The repository's own config can name programs to run (core.fsmonitor), so those are switched off.
  const r = spawnSync(bin, ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-C", cwd, ...args], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "", GIT_OPTIONAL_LOCKS: "0", GIT_CONFIG_NOSYSTEM: "1" },
    maxBuffer: 64 * 1024 * 1024,
  });
  return { ok: r.status === 0, out: r.stdout };
}

export interface FileSig {
  realpath: string;
  size: number;
  mtimeMs: number;
  /** Unlike the modification time, a program cannot set this one back. */
  ctimeMs: number;
  ino: number;
}

function fileSig(path: string): FileSig {
  const real = realpathSync(path);
  const st = statSync(real);
  return { realpath: real, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino };
}

function isExecutableFile(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Finds the program the way a shell would, but only through absolute PATH entries. */
export function resolveProgram(name: string, cwd: string, pathVar: string | undefined): string {
  if (name === "") throw new PlanError("The command is empty.");
  if (name.includes("/")) {
    const p = resolve(cwd, name);
    if (!isExecutableFile(p)) throw new PlanError(`${name} is not an executable file.`);
    return p;
  }
  for (const dir of (pathVar ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const p = join(dir, name);
    if (isExecutableFile(p)) return p;
  }
  throw new PlanError(`${name} was not found on PATH. Aliases and shell functions are not available, because no shell is used.`);
}

function readTextIfSmall(p: string): string | null {
  try {
    const st = statSync(p);
    if (!st.isFile() || st.size > 4 * 1024 * 1024) return null;
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

interface PkgFound {
  file: string;
  scripts: Record<string, string>;
}

function findPackageJson(cwd: string): PkgFound | null {
  for (let dir = cwd; ; dir = dirname(dir)) {
    const file = join(dir, "package.json");
    const text = readTextIfSmall(file);
    if (text !== null) {
      try {
        const scripts = (JSON.parse(text) as { scripts?: Record<string, string> }).scripts ?? {};
        return { file, scripts };
      } catch {
        return { file, scripts: {} };
      }
    }
    if (dirname(dir) === dir) return null;
  }
}

const PKG_MANAGERS = ["npm", "pnpm", "yarn", "bun"];
const RUNNERS = ["npx", "pnpx", "bunx"];
const LIFECYCLE: Record<string, string[]> = {
  install: ["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare"],
  publish: ["prepublishOnly", "prepack", "prepare", "postpack", "publish", "postpublish"],
  pack: ["prepack", "prepare", "postpack"],
  version: ["preversion", "version", "postversion"],
};
const LIFECYCLE_ALIAS: Record<string, string> = { i: "install", add: "install", ci: "install", "install-test": "install", it: "install" };
const NPM_COMMANDS = new Set(["run", "run-script", "rum", "urn", "test", "t", "tst", "start", "stop", "restart", "exec", "x", "dlx", ...Object.keys(LIFECYCLE), ...Object.keys(LIFECYCLE_ALIAS)]);
const SHELLS = ["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh"];
const INTERPRETERS = [...SHELLS, "node", "deno", "bun", "tsx", "ts-node", "python", "python3", "ruby", "perl", "php"];

interface Found {
  /** One line shown to the human. */
  text: string;
  /** What changes if the script changes. */
  parts: string[];
  /** Script bodies, so the guard can read what they would run. */
  bodies?: string[];
}

function packageScripts(pm: string, args: string[], cwd: string): Found | null {
  const pkg = findPackageJson(cwd);
  // an option such as --loglevel silent or --registry URL puts a word before the command, so the command is the first word that is one
  const subAt = args.findIndex((a) => !a.startsWith("-") && (NPM_COMMANDS.has(a) || (pm !== "npm" && pkg?.scripts[a] !== undefined)));
  if (subAt < 0) return null;
  const sub = args[subAt]!;
  const rest = args.slice(subAt + 1).filter((a) => !a.startsWith("-"));
  const names: string[] = [];
  let note = "";
  if (["run", "run-script", "rum", "urn"].includes(sub)) names.push(rest[0] ?? "");
  else if (["test", "t", "tst", "start", "stop", "restart"].includes(sub)) names.push(sub === "t" || sub === "tst" ? "test" : sub);
  else if (LIFECYCLE[LIFECYCLE_ALIAS[sub] ?? sub]) {
    names.push(...(LIFECYCLE[LIFECYCLE_ALIAS[sub] ?? sub] ?? []));
    note = " Installed packages can also run their own install scripts.";
  } else if (pm !== "npm" && pkg?.scripts[sub] !== undefined) names.push(sub);
  else if (["exec", "x", "dlx"].includes(sub)) {
    const target = rest[0] ?? "";
    return { text: `${pm} ${sub} fetches and runs the package "${target}" from the registry`, parts: [`fetch:${target}`] };
  } else return null;
  const parts: string[] = [];
  const lines: string[] = [];
  const bodies: string[] = [];
  for (const base of names) {
    for (const n of pm === "npm" || pm === "yarn" ? [`pre${base}`, base, `post${base}`] : [base]) {
      const body = pkg?.scripts[n];
      if (body !== undefined) {
        lines.push(`${n}: ${body}`);
        bodies.push(body);
        parts.push(`${pkg?.file ?? ""}\0${n}\0${body}`);
      }
    }
  }
  if (lines.length === 0) {
    if (names.length > 0 && names[0] !== "" && !note) return { text: `no script named ${names[0]} in package.json`, parts: [] };
    return note ? { text: note.trim(), parts: [] } : null;
  }
  return { text: `${pkg?.file ?? "package.json"}: ${lines.join(" ; ")}${note}`, parts, bodies };
}

/** The text of the package.json scripts a package manager command would run. */
export function packageScriptBodies(argv: string[], cwd: string): string[] {
  const name = basename(argv[0] ?? "");
  return PKG_MANAGERS.includes(name) ? (packageScripts(name, argv.slice(1), cwd)?.bodies ?? []) : [];
}

/** The git alias with this name as the repository and the user's config define it, or null. */
export function gitAlias(cwd: string, name: string): string | null {
  const r = git(cwd, ["config", "--get", `alias.${name}`]);
  return r.ok ? r.out.trim() : null;
}

const LOADS = /(?:require\(\s*|from\s+|import\s*\(?\s*)(?:'(\.{1,2}\/[^']+)'|"(\.{1,2}\/[^"]+)")/g;
const MAX_LOADED = 40;

/** The file a relative require or import names, with the endings node and bundlers would try. */
function loadedFile(dir: string, spec: string): string | null {
  const base = resolve(dir, spec);
  for (const tail of ["", ".js", ".mjs", ".cjs", ".ts", ".json", "/index.js", "/index.ts"]) {
    try {
      if (statSync(base + tail).isFile()) return base + tail;
    } catch {
      /* try the next ending */
    }
  }
  return null;
}

function scriptFiles(exe: string, argv: string[], cwd: string): Found | null {
  const name = basename(exe);
  const program = readProgramArgs(name.replace(/\d+(\.\d+)*$/, ""), argv.slice(1));
  // a program given as text on the command line has no file to hash
  if (program.code.length > 0 && program.file === null) return null;
  const files = [...program.loads, ...(program.file === null ? [] : [program.file])];
  const parts: string[] = [];
  const shown: string[] = [];
  const queue = files.map((f) => resolve(cwd, f));
  for (const [i, p] of queue.entries()) {
    const text = readTextIfSmall(p);
    if (text === null) continue;
    if (i < files.length) shown.push(p);
    parts.push(`${p}\0${sha(text)}`);
    // files the script loads by a relative path, since git may ignore them and a commit would not show a change
    if (/^(node|tsx|ts-node|deno|bun)$/.test(name.replace(/\d+(\.\d+)*$/, "")) && queue.length < MAX_LOADED) {
      for (const m of text.matchAll(LOADS)) {
        const found = loadedFile(dirname(p), m[1] ?? m[2] ?? "");
        if (found !== null && !queue.includes(found)) queue.push(found);
      }
    }
  }
  if (name === "make" && existsSync(join(cwd, "Makefile"))) {
    const t = readTextIfSmall(join(cwd, "Makefile"));
    if (t !== null) {
      shown.push(join(cwd, "Makefile"));
      parts.push(`Makefile\0${sha(t)}`);
    }
  }
  return parts.length > 0 ? { text: shown.join(", "), parts } : null;
}

/** What the command would run besides the program itself: package.json scripts, a script file, a shebang script. */
export function detectScript(argv: string[], cwd: string): { script: string; scriptSha256: string } {
  const exe = argv[0]!;
  const name = basename(exe).replace(/\.(cmd|exe)$/, "");
  let found: Found | null = null;
  if (PKG_MANAGERS.includes(name)) found = packageScripts(name, argv.slice(1), cwd);
  else if (RUNNERS.includes(name)) {
    const target = argv.slice(1).find((a) => !a.startsWith("-")) ?? "";
    found = { text: `${name} fetches and runs the package "${target}" from the registry`, parts: [`fetch:${target}`] };
  } else if (INTERPRETERS.includes(name.replace(/\d+(\.\d+)*$/, "")) || name === "make") found = scriptFiles(exe, argv, cwd);
  else {
    const head = readTextIfSmall(exe);
    if (head?.startsWith("#!")) found = { text: exe, parts: [`${exe}\0${sha(head)}`] };
  }
  if (!found) return { script: "none", scriptSha256: "none" };
  return { script: found.text, scriptSha256: sha(JSON.stringify(found.parts)) };
}

export interface RunPlan {
  /** Fields of the action that come from looking at the machine. */
  fields: Pick<RunAction, "argv" | "cwd" | "commit" | "dirty" | "script" | "scriptSha256">;
  program: FileSig;
  /** Content fingerprints of the files git lists as different, so an edit after approval is noticed. */
  dirtyHashes: Record<string, string>;
}

function hashDirty(cwd: string, files: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  let budget = MAX_HASHED_BYTES;
  const top = git(cwd, ["rev-parse", "--show-toplevel"]).out.trim();
  for (const f of files) {
    const p = join(top || cwd, f);
    try {
      const st = statSync(p);
      if (!st.isFile()) {
        out[f] = `not a regular file (${st.mode.toString(8)})`;
        continue;
      }
      budget -= st.size;
      out[f] = budget < 0 ? `size ${st.size}` : sha(readFileSync(p));
    } catch {
      out[f] = "missing";
    }
  }
  return out;
}

/** Looks at the machine and builds everything the human will be shown about this command. */
export function planRun(argv: string[], cwdIn: string, env: NodeJS.ProcessEnv): RunPlan {
  if (argv.length === 0) throw new PlanError("The command is empty.");
  let cwd: string;
  try {
    cwd = realpathSync(cwdIn);
  } catch {
    throw new PlanError(`The folder ${cwdIn} does not exist.`);
  }
  const exe = resolveProgram(argv[0]!, cwd, env.PATH);
  const full = [exe, ...argv.slice(1)];
  const head = git(cwd, ["rev-parse", "HEAD"]);
  const commit = head.ok ? head.out.trim() : "none";
  let dirty: string[] = [];
  if (head.ok) {
    const st = git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    if (!st.ok) throw new PlanError("git could not list the changed files, so the folder cannot be described.");
    const entries = st.out.split("\0").filter((e) => e !== "");
    // Renames list the old path as a second entry that has no status prefix; keep the status entries only.
    dirty = entries.filter((e) => /^[ MADRCU?!]{2} /.test(e)).map((e) => e.slice(3));
    if (dirty.length > MAX_DIRTY) dirty = [...dirty.slice(0, MAX_DIRTY), `and ${dirty.length - MAX_DIRTY} more files`];
  }
  const { script, scriptSha256 } = detectScript(full, cwd);
  const listed = dirty.filter((d) => !d.startsWith("and "));
  return {
    fields: { argv: full, cwd, commit, dirty, script, scriptSha256 },
    program: fileSig(exe),
    dirtyHashes: hashDirty(cwd, listed),
  };
}

/** Looks again right before running. Returns a sentence for the first difference, or null when nothing changed. */
export function differs(approved: RunPlan, env: NodeJS.ProcessEnv): string | null {
  let now: RunPlan;
  try {
    now = planRun(approved.fields.argv, approved.fields.cwd, env);
  } catch (e) {
    return e instanceof Error ? e.message : "the command can no longer be described";
  }
  const a = approved.fields;
  const b = now.fields;
  if (b.argv[0] !== a.argv[0]) return `the program now resolves to ${b.argv[0]}`;
  if (a.cwd !== b.cwd) return "the folder now points somewhere else";
  if (a.commit !== b.commit) return `the git commit changed from ${a.commit} to ${b.commit}`;
  if (JSON.stringify(a.dirty) !== JSON.stringify(b.dirty)) return "the list of changed files is different";
  if (a.scriptSha256 !== b.scriptSha256) return "the script this command would run has changed";
  const p = approved.program;
  const q = now.program;
  if (p.realpath !== q.realpath || p.size !== q.size || p.mtimeMs !== q.mtimeMs || p.ctimeMs !== q.ctimeMs || p.ino !== q.ino) return "the program file was replaced or modified";
  for (const [f, h] of Object.entries(approved.dirtyHashes)) {
    if (now.dirtyHashes[f] !== h) return `the file ${f} was edited`;
  }
  return null;
}
