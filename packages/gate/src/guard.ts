import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join, resolve } from "node:path";
import { readProgramArgs } from "./interp.js";
import { gitAlias, isScrubbed, packageScriptBodies } from "./plan.js";
import { parseShell, type Word } from "./shell.js";

export interface GuardContext {
  rules: readonly string[];
  cwd: string;
  pathVar: string | undefined;
  /** Where araxia keeps its state; any command that mentions it is guarded. */
  stateDir: string;
}

export interface Verdict {
  /** Plain sentences, one for each reason this command needs a person. Empty means it passes untouched. */
  reasons: string[];
  /** The command is one program with literal arguments, so it can be shown and run as an argument list. */
  simple: string[] | null;
}

const BUILTINS = new Set([
  "cd", "pushd", "popd", "echo", "printf", "export", "unset", "set", "test", "[", "[[", "true", "false", ":", "pwd", "read", "exit",
  "return", "wait", "type", "hash", "ulimit", "umask", "jobs", "fg", "bg", "kill", "trap", "shift", "getopts", "let", "local",
  "declare", "typeset", "readonly", "shopt", "sleep", "break", "continue", "for", "in", "case", "esac", "select", "until", "while", "if", "then", "else", "elif", "fi", "do", "done", "{", "}", "!", "time",
]);
const RESERVED = new Set(["if", "then", "else", "elif", "fi", "while", "until", "do", "done", "{", "}", "!", "time"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh"]);
const INTERPRETERS = /^(node|deno|bun|tsx|ts-node|python\d*(\.\d+)?|ruby|perl|php)$/;
/** Programs whose first argument is a small program of their own. */
const TEXT_PROGRAMS = /^(awk|gawk|mawk|sed|gsed)$/;
/** Programs that only read what they are given, so a rule's words in their arguments are a search, not a command. */
const READERS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack", "cat", "head", "tail", "less", "more", "wc", "diff", "ls"]);
/** A second name the same program answers to. */
const PROGRAM_ALIASES: Record<string, string> = { vc: "vercel", gmake: "make" };
const DB_CLIENTS = new Set(["psql", "mysql", "mariadb", "sqlite3", "mongosh", "sqlcmd", "redis-cli", "cockroach", "clickhouse-client"]);
const DESTRUCTIVE_SQL = /\b(drop|truncate)\b|\bdelete\s+from\b|\bflush(all|db)\b/i;

/** Programs that run another program. Value flags take the next word with them. */
const WRAPPERS: Record<string, { value: string[]; assigns?: boolean; number?: boolean }> = {
  sudo: { value: ["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-U"], assigns: true },
  doas: { value: ["-u", "-C"] },
  env: { value: ["-u", "-C", "-S"], assigns: true },
  nice: { value: ["-n"] },
  nohup: { value: [] },
  command: { value: [] },
  exec: { value: ["-a"] },
  builtin: { value: [] },
  timeout: { value: ["-s", "-k"], number: true },
  stdbuf: { value: ["-i", "-o", "-e"] },
  setsid: { value: [] },
  ionice: { value: ["-c", "-n", "-p"] },
  caffeinate: { value: ["-t", "-w"] },
  xargs: { value: ["-I", "-n", "-P", "-L", "-d", "-E", "-s", "-a"] },
  watch: { value: ["-n", "-d"] },
  unbuffer: { value: [] },
  corepack: { value: [] },
};
const RUNNERS = new Set(["npx", "pnpx", "bunx"]);
/** Flags that make npm, pnpm and yarn look in another folder or another workspace. They take the next word. */
const DIR_FLAGS = new Set(["--prefix", "-C", "--dir", "--cwd"]);
const WORKSPACE_FLAGS = new Set(["-w", "--workspace", "--filter", "-F"]);
/** Files araxia itself depends on: the hook settings that Claude Code reads. */
const SETTINGS_FILES = ["settings.json", "settings.local.json"];
const RUNNER_SUBS: Record<string, string[]> = { npm: ["exec", "x"], pnpm: ["exec", "dlx"], yarn: ["exec", "dlx"], bun: ["x"] };
const RISKY_GIT_KEYS = /^(alias\.|core\.(sshcommand|pager|editor|fsmonitor|hookspath|askpass)|credential\.|url\.|http\.|protocol\.|diff\.external|gpg\.|filter\.|sequence\.editor)/;

const isAssign = (t: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*=/.test(t);
const bare = (name: string): string => basename(name).replace(/\.(exe|cmd|mjs|js)$/, "");
const program = (name: string): string => PROGRAM_ALIASES[bare(name)] ?? bare(name);

function onPath(name: string, pathVar: string | undefined): boolean {
  if (name.includes("/")) return existsSync(name);
  return (pathVar ?? "").split(delimiter).some((d) => isAbsolute(d) && existsSync(join(d, name)));
}

function readSmall(p: string): string | null {
  try {
    return statSync(p).isFile() && statSync(p).size <= 1024 * 1024 ? readFileSync(p, "utf8") : null;
  } catch {
    return null;
  }
}

/** Spellings that mean the same thing: rm -R is rm -r, git push -d is --delete, vercel --target production is --prod. Short flags stay together as letters. */
function canonical(cmd: string, args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (cmd === "rm" && a === "--recursive") out.push("-r");
    else if (cmd === "rm" && a === "--force") out.push("-f");
    else if (cmd === "vercel" && (a === "--target=production" || (a === "--target" && args[i + 1] === "production"))) {
      out.push("--prod");
      if (a === "--target") i++;
    } else if (cmd === "docker" && (a === "--push" || /^(--output=|-o=?)type=registry/.test(a) || ((a === "--output" || a === "-o") && /^type=registry/.test(args[i + 1] ?? "")))) out.push("push");
    else if (/^-[A-Za-z]+$/.test(a)) {
      const letters = [...a.slice(1)].map((l) => (cmd === "rm" && l === "R" ? "r" : l));
      if (cmd === "git") {
        if (letters.includes("f")) out.push("--force");
        if (letters.includes("d")) out.push("--delete");
        const rest = letters.filter((l) => l !== "f" && l !== "d").join("");
        if (rest !== "") out.push(`-${rest}`);
      } else out.push(`-${letters.join("")}`);
    } else out.push(a);
  }
  return out;
}

const PREFIXING = new Set(["npm", "pnpm", "yarn"]);

/** Does this argument list match a rule such as "git push --force"? */
export function matchesRule(rule: string, argv: string[]): boolean {
  const [cmd, ...wantRaw] = rule.split(/\s+/);
  if (cmd === undefined || argv[0] === undefined || program(argv[0]) !== cmd) return false;
  const args = canonical(cmd, argv.slice(1));
  const want = canonical(cmd, wantRaw);
  return want.every((w) => {
    if (cmd === "git" && w === "--force" && args.some((a) => /^\+[^+]/.test(a))) return true;
    if (cmd === "git" && w === "--delete" && args.some((a) => /^:[^:]/.test(a))) return true;
    if (/^-[A-Za-z]+$/.test(w)) {
      const letters = new Set(args.filter((a) => /^-[A-Za-z]+$/.test(a)).join("").replaceAll("-", ""));
      return [...w.slice(1)].every((l) => letters.has(l));
    }
    // many tools accept the start of a long option (git push --del) or of a command name (npm pub), so a start of four letters or more counts
    if (w.startsWith("--")) return args.some((a) => a === w || a.startsWith(`${w}=`) || (w === "--force" && a.startsWith("--force-")) || (a.startsWith("--") && a.length >= 4 && w.startsWith(a.split("=")[0]!)));
    return args.includes(w) || (PREFIXING.has(cmd) && args.some((a) => a.length >= 3 && !a.startsWith("-") && w.startsWith(a)));
  });
}

function textMentions(rule: string, text: string): boolean {
  return rule.split(/\s+/).every((w) => text.includes(w));
}

function gitSubcommand(args: string[]): { index: number; keys: string[] } {
  const keys: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-c" && args[i + 1] !== undefined) keys.push(args[++i]!.split("=")[0]!.toLowerCase());
    else if (a === "-C" || a === "--git-dir" || a === "--work-tree" || a === "--namespace" || a === "--exec-path") i++;
    else if (a.startsWith("-")) continue;
    else return { index: i, keys };
  }
  return { index: -1, keys };
}

/** How many command lines one question may read, counting every script and nested string. Past this the answer is "ask". */
const READ_BUDGET = 400;
/** Past this the answer is "ask" too, so a line built to be slow to read cannot hold the hook until it times out. */
const TIME_BUDGET_MS = 3000;

const home = (): string => process.env.HOME ?? homedir();
const resolveIn = (dir: string, p: string): string => resolve(dir, p === "~" ? home() : p.startsWith("~/") ? join(home(), p.slice(2)) : p);

/** One position of a glob pattern: a single character, ?, or a [set]. */
function atom(pat: string, p: number): { next: number; ok: (c: string) => boolean } {
  const c = pat[p]!;
  if (c === "?") return { next: p + 1, ok: () => true };
  const close = c === "[" ? pat.indexOf("]", p + 2) : -1;
  if (close < 0) return { next: p + 1, ok: (x) => x === c };
  const negate = pat[p + 1] === "!" || pat[p + 1] === "^";
  const set = pat.slice(p + 1 + (negate ? 1 : 0), close);
  const has = (x: string): boolean => {
    for (let i = 0; i < set.length; i++) {
      if (set[i + 1] === "-" && i + 2 < set.length) {
        if (x >= set[i]! && x <= set[i + 2]!) return true;
        i += 2;
      } else if (set[i] === x) return true;
    }
    return false;
  };
  return { next: close + 1, ok: (x) => has(x) !== negate };
}

/** Does the glob match the whole name? Walks the name once, going back only to the last *, so a long pattern of stars cannot take long. */
function globMatch(pat: string, name: string): boolean {
  let p = 0;
  let i = 0;
  let star = -1;
  let mark = 0;
  while (i < name.length) {
    if (pat[p] === "*") {
      star = p++;
      mark = i;
      continue;
    }
    if (p < pat.length) {
      const a = atom(pat, p);
      if (a.ok(name[i]!)) {
        p = a.next;
        i++;
        continue;
      }
    }
    if (star < 0) return false;
    p = star + 1;
    i = ++mark;
  }
  while (pat[p] === "*") p++;
  return p === pat.length;
}

/** Could this one path segment, read as the shell would expand it, be `name`? An expansion that starts with a dot could spell any hidden name. */
function segmentCouldBe(seg: string, name: string, anchored: boolean, inside: boolean): boolean {
  if (seg === name) return true;
  if (/[$`{]/.test(seg)) return (name.startsWith(".") && seg.startsWith(".")) || (anchored && inside);
  if (!/[*?[]/.test(seg) || (name.startsWith(".") && /^[*?[]/.test(seg))) return false;
  return globMatch(seg, name);
}

/** Folders one or two levels down that hold a package.json, for commands that name a workspace. */
function subPackages(dir: string): string[] {
  const out: string[] = [];
  const kids = (d: string): string[] => {
    try {
      return readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== "node_modules" && !e.name.startsWith(".")).map((e) => join(d, e.name)).slice(0, 100);
    } catch {
      return [];
    }
  };
  for (const a of kids(dir)) {
    out.push(a);
    out.push(...kids(a));
  }
  return out.filter((d) => existsSync(join(d, "package.json"))).slice(0, 200);
}

class Reader {
  readonly reasons = new Set<string>();
  /** Every folder the command line could be in by now, because cd changes where scripts and package.json are read from. */
  private dirs: string[];
  private dirUnknown = false;
  private readonly seen = new Set<string>();
  private budget = READ_BUDGET;
  private readonly deadline = performance.now() + TIME_BUDGET_MS;
  /** What the commands on the current line could be sending to a program's standard input. */
  private feed = "";
  constructor(readonly ctx: GuardContext) {
    this.dirs = [ctx.cwd];
  }

  command(text: string, depth: number): void {
    if (depth > 6) return void this.reasons.add("commands are nested too deeply to read");
    if (--this.budget < 0 || performance.now() > this.deadline) return void this.reasons.add("the command line and the scripts it runs are too large to read completely");
    const parsed = parseShell(text);
    for (const why of parsed.opaque) this.reasons.add(`the command line has ${why}, so it cannot be read completely`);
    const outer = this.feed;
    this.feed = this.feedOf(parsed);
    for (const words of parsed.commands) {
      for (const w of words) this.touchesProtected(w);
      this.simple(words, depth);
    }
    this.feed = outer;
    for (const w of parsed.targets) this.touchesProtected(w);
  }

  /** The text that echo, printf and cat on this line could pipe into an interpreter, and the here-documents. */
  private feedOf(parsed: ReturnType<typeof parseShell>): string {
    const parts = [...parsed.documents];
    for (const words of parsed.commands) {
      const name = bare(words[0]?.text ?? "");
      if (name === "echo" || name === "printf") parts.push(...words.slice(1).map((w) => w.text));
      if (name === "cat") for (const w of words.slice(1)) parts.push(...this.dirs.map((d) => readSmall(resolveIn(d, w.text)) ?? ""));
    }
    return parts.join("\n");
  }

  /** The text of a script file that could be at this path, from any folder the command line may have moved to. Each file is read once. */
  private files(path: string): string[] | null {
    let found = false;
    const out: string[] = [];
    for (const dir of this.dirs) {
      const full = resolveIn(dir, path);
      const text = readSmall(full);
      if (text === null) continue;
      found = true;
      if (this.seen.has(full)) continue;
      this.seen.add(full);
      out.push(text);
    }
    return found ? out : null;
  }

  private readScript(path: string, depth: number): void {
    const texts = this.files(path);
    if (texts === null) this.reasons.add(this.dirUnknown ? `it runs ${path} from a folder that cannot be known` : `it runs ${path}, which cannot be read`);
    else for (const t of texts) this.command(t, depth + 1);
  }

  /** A NAME=value word. */
  private assigned(text: string): void {
    const name = text.split("=")[0]!;
    if (isScrubbed(name) || name === "PATH" || name.startsWith("ARAXIA_")) this.reasons.add(`it sets ${name}, which changes how commands are found or loaded`);
    if (/araxia/i.test(text.slice(name.length))) this.reasons.add("it keeps part of araxia's folder name in a variable");
  }

  private cd(word: Word | undefined): void {
    const target = word?.text ?? "~";
    if (word?.dynamic || target === "-") {
      this.dirUnknown = true;
      return;
    }
    if (basename(target) === ".claude") this.reasons.add("it moves into the Claude Code settings folder");
    const next = new Set(this.dirs);
    for (const d of this.dirs) next.add(resolveIn(d, target));
    this.dirs = [...next].slice(-16);
  }

  /** The package.json scripts that a package manager command would run, read in the folder it would really use. */
  private packageBodies(texts: string[]): string[] {
    const name = basename(texts[0] ?? "");
    if (!["npm", "pnpm", "yarn", "bun"].includes(name)) return [];
    const args: string[] = [];
    const prefixes: string[] = [];
    let workspaces = false;
    const rest = texts.slice(1);
    if (rest[0] === "workspace" || rest[0] === "workspaces") {
      workspaces = true;
      rest.splice(0, rest[0] === "workspace" ? 2 : 1);
    }
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]!;
      const eq = a.indexOf("=");
      const key = a.startsWith("--") && eq > 0 ? a.slice(0, eq) : a;
      if (DIR_FLAGS.has(key)) prefixes.push(eq > 0 && a.startsWith("--") ? a.slice(eq + 1) : rest[++i] ?? "");
      else if (WORKSPACE_FLAGS.has(key)) {
        workspaces = true;
        if (eq < 0 || !a.startsWith("--")) i++;
      } else if (["--workspaces", "-ws", "-r", "--recursive"].includes(a)) workspaces = true;
      else args.push(a);
    }
    let dirs = prefixes.length === 0 ? this.dirs : this.dirs.flatMap((d) => prefixes.map((p) => resolveIn(d, p)));
    if (workspaces) dirs = [...dirs, ...dirs.flatMap(subPackages)];
    if (this.dirUnknown && args.some((a) => a === "run" || a === "run-script")) this.reasons.add("it runs a package script from a folder that cannot be known");
    const fresh: string[] = [];
    for (const body of dirs.flatMap((d) => packageScriptBodies([name, ...args], d))) {
      // a script that runs itself again (npm test calling npm test) is read once
      if (this.seen.has(`script\0${body}`)) continue;
      this.seen.add(`script\0${body}`);
      fresh.push(body);
    }
    return fresh;
  }

  private touchesProtected(word: Word): void {
    const text = word.text;
    const anchored = /^(~|\$HOME|\$\{HOME\})/.test(text) || text.startsWith(home());
    const segs = text.split("/");
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]!;
      if (segmentCouldBe(seg, ".araxia", anchored, i > 0)) {
        this.reasons.add("it reaches into araxia's own state folder");
        return;
      }
      const next = segs[i + 1];
      if (seg === ".gitconfig" || (seg === ".git" && next === "config")) {
        this.reasons.add("it reaches into a git configuration file, which can define commands");
        return;
      }
      if (next !== undefined && segmentCouldBe(seg, ".claude", anchored, i > 0) && SETTINGS_FILES.some((f) => segmentCouldBe(next, f, anchored, true))) {
        this.reasons.add("it reaches into the Claude Code settings that load araxia's hook");
        return;
      }
    }
  }

  private simple(wordsIn: Word[], depth: number): void {
    let words = wordsIn;
    while (words[0] !== undefined && RESERVED.has(words[0].text)) words = words.slice(1);
    while (words[0] !== undefined && isAssign(words[0].text)) {
      this.assigned(words[0].text);
      words = words.slice(1);
    }
    if (words.length === 0) return;
    this.argv(words, depth);
  }

  private argv(words: Word[], depth: number): void {
    const head = words[0]!;
    if (head.dynamic) return void this.reasons.add("the program to run comes from an expansion");
    const name = bare(head.text);
    const texts = words.map((w) => w.text);
    const dyn = words.slice(1).some((w) => w.dynamic);

    if (name === "araxia") return this.araxia(texts.slice(1));
    if (INTERPRETERS.test(name) && bare(texts.find((t, i) => i > 0 && !t.startsWith("-")) ?? "") === "araxia") return this.araxia(texts.slice(texts.findIndex((t, i) => i > 0 && !t.startsWith("-")) + 1));
    if (["export", "declare", "typeset", "readonly"].includes(name)) {
      for (const t of texts.slice(1).filter(isAssign)) this.assigned(t);
      return;
    }
    if (name === "cd" || name === "pushd") return this.cd(words.slice(1).find((w) => !w.text.startsWith("-") || w.text === "-"));
    if (name === "popd") {
      this.dirUnknown = true;
      return;
    }
    if (name === "alias" || name === "unalias" || name === "function") return void this.reasons.add("it defines or removes a shell alias or function");
    if (name === "eval") return this.nested(texts.slice(1).join(" "), dyn, depth);
    if (name === "source" || name === ".") {
      return this.readScript(texts[1] ?? "", depth);
    }
    if (SHELLS.has(name)) return this.shell(texts, dyn, depth);

    const wrap = WRAPPERS[name];
    if (wrap) {
      let i = 1;
      for (; i < texts.length; i++) {
        const t = texts[i]!;
        if (t === "--") {
          i++;
          break;
        }
        if (name === "env" && /^(-S|--split-string)/.test(t)) {
          const attached = t.startsWith("--split-string=") ? t.slice(15) : t.length > 2 && !t.startsWith("--") ? t.slice(2) : null;
          return this.nested(attached ?? texts[i + 1] ?? "", dyn, depth);
        }
        if (wrap.value.includes(t)) i++;
        else if (t.startsWith("-") || (wrap.assigns && isAssign(t)) || (wrap.number && /^\d/.test(t))) {
          if (wrap.assigns && isAssign(t)) this.assigned(t);
        } else break;
      }
      // what xargs reads from standard input is added to the end of the command it starts
      const inner = name === "xargs" ? [...words.slice(i), { text: "$(stdin)", dynamic: true }] : words.slice(i);
      return words.length > i ? this.argv(inner, depth + 1) : void 0;
    }
    if (name === "find") {
      const at = texts.findIndex((t) => ["-exec", "-execdir", "-ok", "-okdir"].includes(t));
      if (at >= 0) {
        const end = texts.findIndex((t, k) => k > at && (t === ";" || t === "+" || t === "\\;"));
        this.argv(words.slice(at + 1, end < 0 ? undefined : end), depth + 1);
      }
    }

    const runnerSub = RUNNER_SUBS[name];
    if (RUNNERS.has(name) || (runnerSub && runnerSub.includes(texts[1] ?? ""))) {
      let i = RUNNERS.has(name) ? 1 : 2;
      for (; i < texts.length; i++) {
        const t = texts[i]!;
        if (t === "--") {
          i++;
          break;
        }
        if (t === "-c" || t === "--call") return this.nested(texts[i + 1] ?? "", dyn, depth);
        if (t.startsWith("--call=")) return this.nested(t.slice(7), dyn, depth);
        if (t === "-p" || t === "--package") i++;
        else if (!t.startsWith("-")) break;
      }
      if (i < texts.length) {
        const pkg = texts[i]!.replace(/(?<=.)@[^/]*$/, "");
        this.argv([{ text: pkg.split("/").pop() ?? pkg, dynamic: false }, ...words.slice(i + 1)], depth + 1);
        this.argv([{ text: pkg, dynamic: false }, ...words.slice(i + 1)], depth + 1);
      }
      return;
    }
    for (const body of this.packageBodies(texts)) this.command(body, depth + 1);

    if (name === "git") return this.git(words, depth);
    this.rules(words);
    this.embedded(words);
    if (DB_CLIENTS.has(name) && DESTRUCTIVE_SQL.test(texts.join(" "))) this.reasons.add(`${name} is given a statement that deletes data`);
    if (INTERPRETERS.test(name) || TEXT_PROGRAMS.test(name)) this.interpreter(name, texts);
    if (name === "make" || name === "gmake") this.make(texts.slice(1), depth);
    if (head.text.includes("/")) this.programFile(head.text, depth);
    if (!BUILTINS.has(name) && !onPath(head.text, this.ctx.pathVar) && !head.text.includes("/")) {
      this.reasons.add(`${head.text} is not a program on PATH, so it may be a shell alias or function`);
    }
  }

  /** A program this reader does not know may run what it is given, so a rule's command inside its arguments counts, even when the whole command is one quoted word. */
  private embedded(words: Word[]): void {
    const name = bare(words[0]?.text ?? "");
    if (BUILTINS.has(name) || READERS.has(name)) return;
    for (const w of words.slice(1)) this.scan(w.text, name, 0);
  }

  private scan(text: string, host: string, depth: number): void {
    const parsed = parseShell(text);
    for (const words of parsed.commands) {
      const texts = words.map((w) => w.text);
      for (let i = 0; i < texts.length; i++) {
        for (const rule of this.ctx.rules) {
          if (program(texts[i]!) === rule.split(/\s+/)[0] && matchesRule(rule, texts.slice(i))) this.reasons.add(`it hands "${rule}" to ${host}, which may run it`);
        }
        if (depth < 4 && /\s/.test(texts[i]!) && --this.budget >= 0) this.scan(texts[i]!, host, depth + 1);
      }
    }
  }

  /** A program run by its path: a script is read as the shell or its interpreter would, and a file that is not there yet may be written by this same line. */
  private programFile(path: string, depth: number): void {
    const present = this.dirs.map((d) => resolveIn(d, path)).filter((f) => existsSync(f));
    if (present.length === 0) return void this.reasons.add(this.dirUnknown ? `it runs ${path} from a folder that cannot be known` : `it runs ${path}, which does not exist yet and may be written by this same command line`);
    for (const full of present) {
      const text = readSmall(full);
      if (text === null || text.includes("\0") || this.seen.has(full)) continue;
      this.seen.add(full);
      const shebang = /^#!\s*(\S+)(?:\s+(\S+))?/.exec(text);
      const interp = shebang ? (bare(shebang[1]!) === "env" ? bare(shebang[2] ?? "") : bare(shebang[1]!)) : "sh";
      if (SHELLS.has(interp)) this.command(text, depth + 1);
      else if (INTERPRETERS.test(interp)) for (const rule of this.ctx.rules) if (textMentions(rule, text)) this.reasons.add(`the program text of ${path} mentions everything in the rule "${rule}"`);
    }
  }

  /** The recipes in a Makefile that the named targets (or the first one) run, with the targets they depend on. */
  private make(args: string[], depth: number): void {
    let file: string | undefined;
    let dirs = this.dirs;
    const targets: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (a === "-f" || a === "--file" || a === "--makefile") file = args[++i];
      else if (a.startsWith("-f") && a.length > 2) file = a.slice(2);
      else if (a === "-C" || a === "--directory") {
        const to = args[++i] ?? ".";
        dirs = dirs.map((d) => resolveIn(d, to));
      } else if (!a.startsWith("-") && !a.includes("=")) targets.push(a);
    }
    const names = file ? [file] : ["GNUmakefile", "makefile", "Makefile"];
    const text = dirs.flatMap((d) => names.map((n) => readSmall(resolveIn(d, n)))).find((t) => t !== null) ?? null;
    if (text === null) return;
    const rules = new Map<string, { deps: string[]; lines: string[] }>();
    const vars = new Map<string, string>();
    let current: string[] = [];
    let first: string | undefined;
    for (const line of text.replace(/\\\n/g, " ").split("\n")) {
      const header = /^([^\s#:=][^:=]*):(?![=:])(.*)$/.exec(line);
      if (line.startsWith("\t")) {
        for (const t of current) rules.get(t)?.lines.push(line.slice(1).replace(/^[@+-]+/, ""));
      } else if (header) {
        current = header[1]!.trim().split(/\s+/);
        const deps = header[2]!.split("#")[0]!.trim().split(/\s+/).filter((d) => d !== "" && !d.includes("|"));
        for (const t of current) {
          const r = rules.get(t) ?? { deps: [], lines: [] };
          r.deps.push(...deps);
          rules.set(t, r);
          if (first === undefined && !t.startsWith(".")) first = t;
        }
      } else if (line.trim() !== "" && !line.startsWith("#")) {
        current = [];
        const assign = /^([A-Za-z_][\w.-]*)\s*([:?+]?)=\s*(.*)$/.exec(line);
        const [, name, op, value] = assign ?? [];
        if (name !== undefined && (op !== "?" || !vars.has(name))) vars.set(name, op === "+" ? `${vars.get(name) ?? ""} ${value ?? ""}`.trim() : (value ?? "").split("#")[0]!.trim());
      }
    }
    // $(NAME) is the Makefile's own variable, so it is filled in from the Makefile; one that is not defined there stays unknown
    const fill = (line: string): string => {
      let out = line.replace(/\$\(MAKE\)/g, "make");
      for (let pass = 0; pass < 3; pass++) out = out.replace(/\$[({]([A-Za-z_][\w.-]*)[)}]/g, (_m, n: string) => vars.get(n) ?? `$${n.replace(/\W/g, "_")}`);
      return out;
    };
    const wanted = new Set<string>();
    const visit = (t: string): void => {
      if (wanted.has(t) || !rules.has(t)) return;
      wanted.add(t);
      for (const d of rules.get(t)!.deps) visit(d);
    };
    for (const t of targets.length > 0 ? targets : first ? [first] : []) visit(t);
    for (const t of wanted) for (const line of rules.get(t)!.lines) this.command(fill(line), depth + 1);
  }

  private araxia(args: string[]): void {
    if (["setup", "pair", "forget", "secret", "hook", "resume"].includes(args[0] ?? "")) this.reasons.add(`araxia ${args[0]} changes what araxia trusts`);
  }

  private rules(words: Word[]): void {
    const texts = words.map((w) => w.text);
    const dynamic = words.slice(1).some((w) => w.dynamic);
    for (const rule of this.ctx.rules) {
      if (matchesRule(rule, texts)) {
        this.reasons.add(`it matches the rule "${rule}"`);
        continue;
      }
      const ruleWords = rule.split(/\s+/);
      if (!dynamic || program(texts[0] ?? "") !== ruleWords[0]) continue;
      // An expansion could supply what the rule is looking for, unless the subcommand is written out and is a different one.
      const plain = ruleWords.slice(1).filter((w) => !w.startsWith("-"));
      const subAt = program(texts[0] ?? "") === "git" ? gitSubcommand(texts.slice(1)).index + 1 : texts.findIndex((t, i) => i > 0 && !t.startsWith("-"));
      const sub = words[subAt];
      if (plain.length > 0 && sub !== undefined && subAt > 0 && !sub.dynamic && sub.text !== plain[0]) continue;
      this.reasons.add(`its arguments come from expansions and the program is covered by "${rule}"`);
    }
  }

  private nested(text: string, dynamic: boolean, depth: number): void {
    if (dynamic) this.reasons.add("it runs text that comes from an expansion");
    this.command(text, depth + 1);
  }

  private shell(texts: string[], dynamic: boolean, depth: number): void {
    const args = texts.slice(1);
    let i = 0;
    let inline = false;
    for (; i < args.length; i++) {
      const a = args[i]!;
      if (/^-[A-Za-z]*c[A-Za-z]*$/.test(a)) {
        inline = true;
        i++;
        break;
      }
      if (!a.startsWith("-")) break;
    }
    const target = args[i];
    if (target === undefined) return void this.reasons.add("it starts a shell that reads commands from input");
    if (inline) return this.nested(target, dynamic, depth);
    this.readScript(target, depth);
  }

  private interpreter(name: string, texts: string[]): void {
    const args = texts.slice(1);
    const fromFiles = (names: (string | null)[]): string[] => names.flatMap((f) => (f === null ? [] : this.dirs.map((d) => readSmall(resolveIn(d, f)) ?? "")));
    let code: string[];
    if (TEXT_PROGRAMS.test(name)) code = [...args, ...fromFiles(args.map((a, i) => (args[i - 1] === "-f" ? a : null)))];
    else {
      const p = readProgramArgs(name, args);
      code = [...p.code, ...fromFiles([p.file, ...p.loads])];
      if (p.stdin) {
        if (this.feed === "") this.reasons.add(`${name} reads its program from input that cannot be seen`);
        code.push(this.feed);
      }
    }
    const text = code.join("\n");
    for (const rule of this.ctx.rules) {
      if (textMentions(rule, text)) this.reasons.add(`the program text it runs mentions everything in the rule "${rule}"`);
    }
  }

  private git(words: Word[], depth: number): void {
    const texts = words.map((w) => w.text);
    const sub = gitSubcommand(texts.slice(1));
    for (const k of sub.keys) if (RISKY_GIT_KEYS.test(k)) this.reasons.add(`git is given the setting ${k} on the command line, which can run other programs`);
    const name = sub.index < 0 ? undefined : texts[sub.index + 1];
    if (name === "config" && texts.slice(sub.index + 2).some((a) => RISKY_GIT_KEYS.test(a.toLowerCase()))) this.reasons.add("it changes a git setting that can define or run commands");
    if (name !== undefined) {
      const alias = gitAlias(this.ctx.cwd, name);
      if (alias !== null && alias !== "") {
        if (alias.startsWith("!")) return this.command(alias.slice(1), depth + 1);
        const expanded = alias.split(/\s+/).map((t) => ({ text: t, dynamic: false }));
        return this.argv([...words.slice(0, sub.index + 1), ...expanded, ...words.slice(sub.index + 2)], depth + 1);
      }
    }
    this.rules(words);
  }
}

/** Decides whether a command line needs a person before it runs. Anything that cannot be read counts as guarded. */
export function inspect(command: string, ctx: GuardContext): Verdict {
  const reader = new Reader(ctx);
  if (command.includes(ctx.stateDir) || /(^|[/\s'"=~])\.araxia(\/|\s|'|"|$)/.test(command)) reader.reasons.add("it mentions araxia's own state folder");
  reader.command(command, 0);
  const parsed = parseShell(command);
  const only = parsed.commands.length === 1 && parsed.opaque.length === 0 ? parsed.commands[0]! : null;
  const simple = only !== null && only.every((w) => !w.dynamic) && !isAssign(only[0]?.text ?? "=") && !RESERVED.has(only[0]?.text ?? "") ? only.map((w) => w.text) : null;
  return { reasons: [...reader.reasons], simple };
}
