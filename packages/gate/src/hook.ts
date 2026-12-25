import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { actionProblems, parseJson, type RunAction } from "@araxia/core";
import { approve, commonFields } from "./ask.js";
import { saveTicket } from "./carry.js";
import { inspect } from "./guard.js";
import { planRun, PlanError, resolveProgram } from "./plan.js";
import { invocation, loadConfig, stateDir } from "./state.js";
import { say } from "./terminal.js";

interface HookInput {
  tool_name?: unknown;
  tool_input?: Record<string, unknown>;
  cwd?: unknown;
}

const READ_TOOLS = ["Read", "Grep", "Glob"];
const FILE_TOOLS = [...READ_TOOLS, "Write", "Edit", "MultiEdit", "NotebookEdit"];
const SETTINGS = /\/\.claude\/settings[^/]*\.json$/;

const shq = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

export interface HookResult {
  /** What goes to standard output, or null to let the call through untouched. */
  output: Record<string, unknown> | null;
}

function decision(kind: "allow" | "deny", reason: string, extra: Record<string, unknown> = {}): HookResult {
  return { output: { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: kind, permissionDecisionReason: reason, ...extra } } };
}

/** Shell form for commands that cannot be shown as one argument list. */
function shellFor(env: NodeJS.ProcessEnv): string {
  const s = env.SHELL ?? "";
  return /^\/.*\/(bash|zsh)$/.test(s) ? s : "/bin/bash";
}

/**
 * The Claude Code PreToolUse hook. Guarded commands wait for the person, then the command is rewritten to
 * `araxia run --ticket`, which checks the approval again and runs exactly the approved argument list.
 */
export async function handleHook(stdin: string, selfPath: string): Promise<HookResult> {
  let input: HookInput;
  try {
    input = parseJson(stdin) as unknown as HookInput;
  } catch {
    return decision("deny", "araxia could not read the hook input, so it blocked the call.");
  }
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const toolInput = input.tool_input ?? {};
  const home = stateDir();

  if (FILE_TOOLS.includes(tool)) {
    const cwd = typeof input.cwd === "string" ? input.cwd : process.cwd();
    const named = [toolInput.file_path, toolInput.notebook_path, toolInput.path].find((p): p is string => typeof p === "string");
    // Grep and Glob search below a folder, so a search that starts above the state folder can reach it too
    const searches = tool === "Grep" || tool === "Glob";
    const target = resolve(cwd, named ?? (searches ? "." : "/"));
    let real = target;
    try {
      real = realpathSync(target);
    } catch {
      /* a file that does not exist yet is checked by its name */
    }
    const inside = (p: string): boolean => p === home || p.startsWith(`${home}/`);
    const reaches = (p: string): boolean => inside(p) || (searches && home.startsWith(`${p === "/" ? "" : p}/`));
    const pattern = typeof toolInput.pattern === "string" && tool === "Glob" ? toolInput.pattern : "";
    if (reaches(real) || reaches(target) || (pattern.startsWith("/") && reaches(resolve(pattern.replace(/[*?[{].*$/, "") || "/")))) {
      return decision("deny", "araxia's state folder holds the pinned keys and secrets. An agent may not read or change it.");
    }
    if (!READ_TOOLS.includes(tool) && (SETTINGS.test(real) || SETTINGS.test(target))) {
      return decision("deny", "These are the Claude Code settings that load araxia's hook. An agent may not change them.");
    }
    return { output: null };
  }
  // Bash, and any other tool that takes a shell command, such as Monitor
  const command = typeof toolInput.command === "string" ? toolInput.command : null;
  if (command === null) return tool === "Bash" ? decision("deny", "The Bash call has no command text, so araxia could not read it.") : { output: null };
  const cfg = loadConfig();
  if (!cfg) return decision("deny", `araxia is not set up on this machine, so it blocked the call. Run: ${invocation()} setup`);
  const cwd = typeof input.cwd === "string" ? input.cwd : process.cwd();

  const verdict = inspect(command, { rules: cfg.guard, cwd, pathVar: process.env.PATH, stateDir: home });
  if (verdict.reasons.length === 0) return { output: null };
  say(`araxia: this command needs approval because ${verdict.reasons.join("; ")}.`);

  let planned: ReturnType<typeof planRun>;
  const build = (): RunAction => {
    let argv = verdict.simple;
    if (argv) {
      try {
        resolveProgram(argv[0]!, cwd, process.env.PATH);
      } catch {
        argv = null;
      }
    }
    planned = planRun(argv ?? [shellFor(process.env), "-c", command], cwd, process.env);
    const action: RunAction = { ...commonFields(cfg), kind: "run", ...planned.fields };
    const problems = actionProblems(action);
    if (problems.length > 0) throw new PlanError(`This command cannot be shown plainly: ${problems.map((p) => p.sentence).join(" ")}`);
    return action;
  };
  let outcome;
  try {
    outcome = await approve(build, cfg);
  } catch (e) {
    return decision("deny", `araxia could not ask: ${e instanceof Error ? e.message : "error"}`);
  }
  if (!outcome.ok) {
    return decision("deny", `${outcome.sentence}${outcome.note ? ` The person wrote: "${outcome.note}"` : ""} The command was not run.`);
  }
  saveTicket({ action: outcome.action as RunAction, receipt: outcome.text, plan: planned! });
  const rewritten = `${shq(process.execPath)} ${shq(selfPath)} run --ticket ${outcome.action.nonce}`;
  return decision("allow", "Approved on the person's device.", { updatedInput: { ...toolInput, command: rewritten } });
}
