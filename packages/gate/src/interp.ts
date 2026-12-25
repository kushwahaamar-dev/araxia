// What an interpreter such as node or python3 will run, read from its command line. The guard uses it to see the
// code, and plan.ts uses it to hash the files, so both agree on which word is the script.

export interface Program {
  /** Code given on the command line (-e, -c, -pe, --eval=...). */
  code: string[];
  /** The script file, if one is named. */
  file: string | null;
  /** Files loaded before the script (-r, --import). */
  loads: string[];
  /** The program comes from standard input. */
  stdin: boolean;
}

const VALUE_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "-W", "-X", "-I", "-m", "--env-file", "--conditions"]);
const LOADERS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader"]);
const SHORT_VALUE = new Set(["W", "X", "I", "m", "r"]);
const INLINE = new Set(["-e", "-E", "-c", "--eval", "--print"]);
const INFO = new Set(["--version", "-v", "-V", "--help", "-h"]);
const SUBCOMMANDS = new Set(["run", "eval", "test", "x", "task"]);

export function readProgramArgs(name: string, args: string[]): Program {
  const out: Program = { code: [], file: null, loads: [], stdin: false };
  const sub = name === "deno" || name === "bun";
  let has = false;
  let positional = 0;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") {
      out.file = args[i + 1] ?? null;
      return out;
    }
    if (a === "-") {
      out.stdin = true;
      return out;
    }
    if (INFO.has(a)) has = true;
    else if (/^--(eval|print)=/.test(a)) {
      out.code.push(a.slice(a.indexOf("=") + 1));
      has = true;
    } else if (/^--(require|import|loader|experimental-loader)=/.test(a)) out.loads.push(a.slice(a.indexOf("=") + 1));
    else if (INLINE.has(a) || (a === "-p" && name === "node") || (a === "-r" && name === "php")) {
      out.code.push(args[++i] ?? "");
      has = true;
    } else if (VALUE_FLAGS.has(a)) {
      const v = args[++i];
      if (v !== undefined && LOADERS.has(a)) out.loads.push(v);
      if (a === "-m") has = true;
    } else if (/^-[A-Za-z][A-Za-z0-9]+$/.test(a)) {
      // letters written together: -pe, -le, -lane, or a value stuck to its flag such as -Wignore
      const letters = a.slice(1);
      if (SHORT_VALUE.has(letters[0]!)) {
        if (letters[0] === "r") out.loads.push(a.slice(2));
        if (letters[0] === "m") has = true;
      } else if (/[eEc]/.test(letters)) {
        out.code.push(args[++i] ?? "");
        has = true;
      }
    } else if (!a.startsWith("-")) {
      if (sub && positional++ === 0 && SUBCOMMANDS.has(a)) {
        if (a === "eval") {
          out.code.push(args[++i] ?? "");
          has = true;
        }
        continue;
      }
      out.file = a;
      return out;
    }
  }
  out.stdin = !has;
  return out;
}
