import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, delimiter, isAbsolute, join } from "node:path";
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
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const INTERPRETERS = /^(node|deno|bun|tsx|ts-node|python\d*(\.\d+)?|ruby|perl|php)$/;
const INLINE = new Set(["-e", "-c", "-p", "--eval", "--print", "-E"]);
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
};
const RUNNERS = new Set(["npx", "pnpx", "bunx"]);
const RUNNER_SUBS: Record<string, string[]> = { npm: ["exec", "x"], pnpm: ["exec", "dlx"], yarn: ["exec", "dlx"], bun: ["x"] };
const RISKY_GIT_KEYS = /^(alias\.|core\.(sshcommand|pager|editor|fsmonitor|hookspath|askpass)|credential\.|url\.|http\.|protocol\.|diff\.external|gpg\.|filter\.|sequence\.editor)/;

const isAssign = (t: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*=/.test(t);
const bare = (name: string): string => basename(name).replace(/\.(exe|cmd|mjs|js)$/, "");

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

/** Does this argument list match a rule such as "git push --force"? */
export function matchesRule(rule: string, argv: string[]): boolean {
  const [cmd, ...want] = rule.split(/\s+/);
  if (cmd === undefined || bare(argv[0] ?? "") !== cmd) return false;
  const args = argv.slice(1);
  return want.every((w) => {
    if (cmd === "git" && (w === "--force" || w === "-f") && args.some((a) => /^\+[^+]/.test(a))) return true;
    if (cmd === "git" && w === "--delete" && args.some((a) => /^:[^:]/.test(a))) return true;
    if (/^-[A-Za-z]+$/.test(w)) {
      const letters = new Set(args.filter((a) => /^-[A-Za-z]+$/.test(a)).join("").replaceAll("-", ""));
      return [...w.slice(1)].every((l) => letters.has(l));
    }
    if (w.startsWith("--")) return args.some((a) => a === w || a.startsWith(`${w}=`) || (w === "--force" && a.startsWith("--force-")));
    return args.includes(w);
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

class Reader {
  readonly reasons = new Set<string>();
  constructor(readonly ctx: GuardContext) {}

  command(text: string, depth: number): void {
    if (depth > 6) return void this.reasons.add("commands are nested too deeply to read");
    const parsed = parseShell(text);
    for (const why of parsed.opaque) this.reasons.add(`the command line has ${why}, so it cannot be read completely`);
    for (const words of parsed.commands) this.simple(words, depth);
  }

  private simple(wordsIn: Word[], depth: number): void {
    let words = wordsIn;
    while (words[0] !== undefined && RESERVED.has(words[0].text)) words = words.slice(1);
    while (words[0] !== undefined && isAssign(words[0].text)) {
      const name = words[0].text.split("=")[0]!;
      if (isScrubbed(name) || name === "PATH") this.reasons.add(`it sets ${name}, which changes how commands are found or loaded`);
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

    if (name === "araxia") {
      if (["setup", "pair", "forget", "secret", "hook"].includes(texts[1] ?? "")) this.reasons.add(`araxia ${texts[1]} changes what araxia trusts`);
      return;
    }
    if (["export", "declare", "typeset", "readonly"].includes(name)) {
      for (const t of texts.slice(1).filter(isAssign)) {
        if (isScrubbed(t.split("=")[0]!) || t.startsWith("PATH=")) this.reasons.add(`it sets ${t.split("=")[0]}, which changes how commands are found or loaded`);
      }
      return;
    }
    if (name === "alias" || name === "unalias" || name === "function") return void this.reasons.add("it defines or removes a shell alias or function");
    if (name === "eval") return this.nested(texts.slice(1).join(" "), dyn, depth);
    if (name === "source" || name === ".") {
      const file = readSmall(join(this.ctx.cwd, texts[1] ?? ""));
      return file === null ? void this.reasons.add(`it reads ${texts[1] ?? "a file"}, which cannot be checked`) : this.command(file, depth + 1);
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
        if (wrap.value.includes(t)) i++;
        else if (t.startsWith("-") || (wrap.assigns && isAssign(t)) || (wrap.number && /^\d/.test(t))) {
          if (wrap.assigns && isAssign(t) && (isScrubbed(t.split("=")[0]!) || t.startsWith("PATH="))) this.reasons.add(`it sets ${t.split("=")[0]}, which changes how commands are found or loaded`);
        } else break;
      }
      return words.length > i ? this.argv(words.slice(i), depth + 1) : void 0;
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
        if (t === "-p" || t === "--package" || t === "-c") i++;
        else if (!t.startsWith("-")) break;
      }
      if (i < texts.length) {
        const pkg = texts[i]!.replace(/(?<=.)@[^/]*$/, "");
        this.argv([{ text: pkg.split("/").pop() ?? pkg, dynamic: false }, ...words.slice(i + 1)], depth + 1);
        this.argv([{ text: pkg, dynamic: false }, ...words.slice(i + 1)], depth + 1);
      }
      return;
    }
    for (const body of packageScriptBodies(texts, this.ctx.cwd)) this.command(body, depth + 1);

    if (name === "git") return this.git(words, depth);
    this.rules(words);
    if (DB_CLIENTS.has(name) && DESTRUCTIVE_SQL.test(texts.join(" "))) this.reasons.add(`${name} is given a statement that deletes data`);
    if (INTERPRETERS.test(name)) this.interpreter(texts);
    if (!BUILTINS.has(name) && !onPath(head.text, this.ctx.pathVar) && !head.text.includes("/")) {
      this.reasons.add(`${head.text} is not a program on PATH, so it may be a shell alias or function`);
    }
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
      if (!dynamic || bare(texts[0] ?? "") !== ruleWords[0]) continue;
      // An expansion could supply what the rule is looking for, unless the subcommand is written out and is a different one.
      const plain = ruleWords.slice(1).filter((w) => !w.startsWith("-"));
      const subAt = bare(texts[0] ?? "") === "git" ? gitSubcommand(texts.slice(1)).index + 1 : texts.findIndex((t, i) => i > 0 && !t.startsWith("-"));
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
    const file = readSmall(join(this.ctx.cwd, target));
    if (file === null) this.reasons.add(`it runs the script ${target}, which cannot be read`);
    else this.command(file, depth + 1);
  }

  private interpreter(texts: string[]): void {
    const args = texts.slice(1);
    let code = "";
    const at = args.findIndex((a) => INLINE.has(a));
    if (at >= 0) code = args[at + 1] ?? "";
    else {
      const file = args.find((a) => !a.startsWith("-"));
      code = (file && readSmall(join(this.ctx.cwd, file))) || "";
    }
    for (const rule of this.ctx.rules) {
      if (textMentions(rule, code)) this.reasons.add(`the program text it runs mentions everything in the rule "${rule}"`);
    }
  }

  private git(words: Word[], depth: number): void {
    const texts = words.map((w) => w.text);
    const sub = gitSubcommand(texts.slice(1));
    for (const k of sub.keys) if (RISKY_GIT_KEYS.test(k)) this.reasons.add(`git is given the setting ${k} on the command line, which can run other programs`);
    const name = sub.index < 0 ? undefined : texts[sub.index + 1];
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
