import { existsSync, readFileSync, rmSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { actionProblems, decodeReceipt, parseTime, newSecret, toB64u, verify, type RunAction } from "@araxia/core";
import { approve, commonFields, enrollKey, type Outcome } from "./ask.js";
import { carryRun, loadTicket, saveTicket } from "./carry.js";
import { addHook, claudeIsHere, hookLines, hookProblem, installBundle, removeHook } from "./claude.js";
import { handleHook } from "./hook.js";
import { pageHash } from "./page.js";
import { planRun, PlanError, type RunPlan } from "./plan.js";
import { buildRequest, RequestError, sendApproved } from "./request.js";
import {
  appendLog,
  defaultConfig,
  ensureState,
  loadConfig,
  loadSecrets,
  readLog,
  requireConfig,
  saveConfig,
  saveRefusals,
  saveSecret,
  stateDir,
  StateError,
  ticketFile,
  unfinishedClaims,
  updateConfig,
  invocation,
  type Config,
} from "./state.js";
import { renderAction, say } from "./terminal.js";
import { TEST_BUILD } from "./testbuild.js";

const USAGE = `araxia: your agent asks, your fingerprint answers.

  araxia setup [--port N] [--hook yes|no]   touch once on this computer and pin the key
  araxia repair [--hook yes|no]             copy the program again and fix the Claude Code hook
  araxia pair --site <https://...>          pair a phone (prints a QR code)
  araxia run [--via local|phone] -- <command...>
                                            show the exact command, wait, run it once
  araxia request <METHOD> <url> [--header 'Name: value']... [--data text|@file]
  araxia secret set|list|rm <NAME>          secrets the gate adds to requests (set reads stdin)
  araxia hook                               for Claude Code's PreToolUse (reads JSON on stdin)
  araxia resume                             let the agent ask again after two refusals
  araxia log                                what was asked, answered and run
  araxia verify <receipt|nonce|file>        check a receipt against the pinned keys
  araxia export <receipt|nonce|file>        print a file the site's /verify page can open
  araxia guard list|add|rm <rule>           commands that need approval
  araxia presence required|off              also require the band to look worn when acting
  araxia status | hash | forget --yes
`;

const EXIT = { refused: 3, failed: 4 } as const;

function fail(message: string, code: number = EXIT.failed): never {
  say(`araxia: ${message}`);
  process.exit(code);
}

function requireTty(what: string): void {
  if (process.stdin.isTTY || (TEST_BUILD && process.env.ARAXIA_ALLOW_NO_TTY === "1")) return;
  fail(`${what} needs a person at a terminal, and this command has none.`);
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, v === undefined ? 1 : 2);
  return v;
}

function explain(o: Extract<Outcome, { ok: false }>): never {
  say(`araxia: not run. ${o.sentence}${o.note ? ` The person wrote: "${o.note}"` : ""}`);
  process.exit(o.why === "refused" || o.why === "paused" ? EXIT.refused : EXIT.failed);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin as AsyncIterable<Buffer>) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

/** An action that is only a question about araxia itself, such as forgetting every key. It is never run. */
function selfAction(cfg: Config, words: string[]): RunAction {
  return { ...commonFields(cfg), kind: "run", argv: ["araxia", ...words], cwd: process.cwd(), commit: "none", dirty: [], script: "none", scriptSha256: "none" };
}

async function confirmSelf(cfg: Config, words: string[]): Promise<void> {
  if (cfg.keys.length === 0) return;
  const o = await approve(() => selfAction(cfg, words), cfg);
  if (!o.ok) explain(o);
}

async function run(args: string[]): Promise<void> {
  const cut = args.indexOf("--");
  const own = cut < 0 ? args : args.slice(0, cut);
  const ticket = flag(own, "--ticket");
  const via = flag(own, "--via") as "local" | "phone" | undefined;
  if (ticket !== undefined) {
    let t;
    try {
      t = loadTicket(ticket);
    } catch {
      return fail("There is no approval with that number. It may have been used or removed.");
    }
    const out = await carryRun(t);
    rmSync(ticketFile(ticket), { force: true });
    if (!out.ran) say(`araxia: ${out.sentence ?? "not run."}`);
    process.exit(out.code);
  }
  const cmd = cut < 0 ? [] : args.slice(cut + 1);
  if (cmd.length === 0) return fail("Usage: araxia run -- <command> [arguments...]");
  const cfg = requireConfig();
  let planned;
  const build = (): RunAction => {
    planned = planRun(cmd, process.cwd(), process.env);
    const action: RunAction = { ...commonFields(cfg), kind: "run", ...planned.fields };
    const problems = actionProblems(action);
    if (problems.length > 0) throw new PlanError(`This command cannot be shown plainly: ${problems.map((p) => p.sentence).join(" ")}`);
    return action;
  };
  let o: Outcome;
  try {
    o = await approve(build, cfg, via ? { via } : {});
  } catch (e) {
    return fail(e instanceof Error ? e.message : "error");
  }
  if (!o.ok) explain(o);
  saveTicket({ action: o.action as RunAction, receipt: o.text, plan: planned! as RunPlan });
  const out = await carryRun(loadTicket(o.action.nonce));
  rmSync(ticketFile(o.action.nonce), { force: true });
  if (!out.ran) say(`araxia: ${out.sentence ?? "not run."}`);
  process.exit(out.code);
}

async function request(args: string[]): Promise<void> {
  const cfg = requireConfig();
  const via = flag(args, "--via") as "local" | "phone" | undefined;
  const names = Object.keys(loadSecrets());
  let action;
  try {
    action = buildRequest(cfg, args, names);
  } catch (e) {
    return fail(e instanceof Error ? e.message : "error");
  }
  const built = action;
  const o = await approve(() => ({ ...built, ...commonFields(cfg) }), cfg, via ? { via } : {});
  if (!o.ok) explain(o);
  try {
    const sent = await sendApproved(cfg, o.action as typeof built, o.text);
    say(`HTTP ${sent.status}`);
    process.stdout.write(sent.body);
    process.exit(sent.status < 400 ? 0 : 1);
  } catch (e) {
    if (e instanceof RequestError) fail(e.message);
    throw e;
  }
}

async function secret(args: string[]): Promise<void> {
  const [sub, name] = args;
  if (sub === "list") return void process.stdout.write(Object.keys(loadSecrets()).join("\n") + "\n");
  if (name === undefined || !/^[A-Za-z0-9_.-]+$/.test(name)) return fail("Usage: araxia secret set|rm <NAME>   (NAME uses letters, digits, _ . -)");
  if ((sub === "set" || sub === "rm") && Object.hasOwn(loadSecrets(), name)) {
    // replacing or removing a token changes whose identity an approved request acts as
    requireTty(sub === "set" ? "Replacing a secret" : "Removing a secret");
    const cfg = loadConfig();
    if (cfg) await confirmSelf(cfg, ["secret", sub, name]);
  }
  if (sub === "set") {
    ensureState();
    const value = (await readStdin()).replace(/\r?\n$/, "");
    if (value === "") return fail("The secret on standard input was empty.");
    saveSecret(name, value);
    return say(`Stored ${name}. It is shown by name only and never printed.`);
  }
  if (sub === "rm") {
    const keep = Object.entries(loadSecrets()).filter(([k]) => k !== name);
    rmSync(`${stateDir()}/secrets.json`, { force: true });
    for (const [k, v] of keep) saveSecret(k, v);
    return say(`Removed ${name}.`);
  }
  fail("Usage: araxia secret set|list|rm <NAME>");
}

async function offerHook(args: string[], bundle: string): Promise<void> {
  if (!claudeIsHere()) return say("Claude Code was not found in your home folder, so no hook was added. `araxia hook` reads the PreToolUse JSON whenever you want to wire it up.");
  say(`Claude Code is here. This goes into ~/.claude/settings.json:\n${hookLines(bundle)}`);
  let yes = flag(args, "--hook");
  if (yes === undefined) {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    yes = (await rl.question("Add it? [y/N] ")).trim().toLowerCase().startsWith("y") ? "yes" : "no";
    rl.close();
  }
  if (yes !== "yes") return say("No hook added.");
  const done = addHook(bundle);
  say(done === "present" ? "The hook was already there." : `Hook ${done}. Start a new Claude Code session to load it.`);
}

async function setup(args: string[]): Promise<void> {
  requireTty("Setup");
  const home = ensureState();
  const existing = loadConfig();
  if (existing && existing.keys.length > 0) return fail(`This machine is already set up. To add a phone run: ${invocation()} pair --site <https://...>`);
  const cfg = existing ?? defaultConfig();
  const port = flag(args, "--port");
  if (port !== undefined) cfg.port = Number(port);
  say(`Setting up in ${home}.`);
  saveConfig(cfg, home);
  const entry = await enrollKey(cfg, "local").catch((e: unknown) => fail(`Pairing failed: ${e instanceof Error ? e.message : "error"}`));
  cfg.keys.push(entry);
  saveConfig(cfg, home);
  say("Key received. Now one approval, to prove it signs.");
  const o = await approve(() => selfAction(cfg, ["setup", "finished"]), cfg, { via: "local" });
  if (!o.ok) {
    cfg.keys.pop();
    saveConfig(cfg, home);
    return explain(o);
  }
  appendLog({ event: "enrolled", detail: "local" }, home);
  say(`\nSet up. These commands will wait for you:\n  ${cfg.guard.join("\n  ")}\nChange the list with: araxia guard add|rm "<rule>"\n`);
  const bundle = installBundle(home);
  say(`A copy of the program is kept in ${bundle}. Use it from now on: node ${bundle} run -- <command>\n`);
  await offerHook(args, bundle);
}

async function repair(args: string[]): Promise<void> {
  requireTty("Repairing");
  requireConfig();
  const bundle = installBundle(stateDir());
  say(`A copy of the program is kept in ${bundle}.`);
  await offerHook(args, bundle);
}

async function pair(args: string[]): Promise<void> {
  requireTty("Pairing");
  const cfg = requireConfig();
  const site = flag(args, "--site") ?? cfg.site;
  if (!site) return fail(`Say where the phone page lives: ${invocation()} pair --site https://your-site`);
  const u = new URL(site);
  if (u.protocol !== "https:" && u.hostname !== "localhost") return fail("A phone passkey needs an https address.");
  await confirmSelf(cfg, ["pair", u.origin]);
  const secret = toB64u(newSecret());
  updateConfig((c) => {
    c.site = u.origin;
    c.mailbox = { secret, next: 0 };
  });
  const fresh = requireConfig();
  const entry = await enrollKey(fresh, "phone").catch((e: unknown) => fail(`Pairing failed: ${e instanceof Error ? e.message : "error"}`));
  updateConfig((c) => void c.keys.push(entry));
  say("Phone key received. Now one approval on the phone, to prove it signs.");
  const o = await approve(() => selfAction(fresh, ["pair", "finished"]), requireConfig(), { via: "phone" });
  if (!o.ok) {
    updateConfig((c) => void c.keys.pop());
    return explain(o);
  }
  say("Phone paired.");
}

function showLog(): void {
  const entries = readLog();
  for (const e of entries) say(`${e.at} ${e.event.padEnd(8)} ${e.kind ?? ""} ${e.summary ?? e.detail ?? ""}`.trimEnd());
  const open = unfinishedClaims().filter((n) => !entries.some((e) => e.nonce === n && (e.event === "finished" || e.event === "blocked")));
  if (open.length > 0) say(`\n${open.length} approval(s) were used but never reported finished (a crash, or still running): ${open.join(" ")}`);
}

const NOT_PROVEN = "This does not prove that the person understood the text, that the key belongs to the person you think it does, or what happened after approval.";

function receiptText(input: string): string {
  const byNonce = `${stateDir()}/receipts/${input}.receipt`;
  return (/^[A-Za-z0-9_-]{43}$/.test(input) && existsSync(byNonce) ? readFileSync(byNonce, "utf8") : existsSync(input) ? readFileSync(input, "utf8") : input).trim();
}

function exportCommand(args: string[]): void {
  const input = args[0];
  if (input === undefined) return fail("Usage: araxia export <receipt text | file | nonce>");
  const cfg = requireConfig();
  const text = receiptText(input);
  let id: string;
  try {
    id = decodeReceipt(text).response.credentialId;
  } catch {
    return fail("That is not a receipt.");
  }
  const pinned = cfg.keys.find((k) => k.key.credentialId === id);
  if (!pinned) return fail("This receipt was not signed by a key pinned on this machine.");
  process.stdout.write(JSON.stringify({ receipt: text, pinned: pinned.key, rpId: pinned.rpId, origin: pinned.origin }, null, 2) + "\n");
}

async function verifyCommand(args: string[]): Promise<void> {
  const input = args[0];
  if (input === undefined) return fail("Usage: araxia verify <receipt text | file | nonce>");
  const cfg = requireConfig();
  const text = receiptText(input);
  let when = Date.now();
  try {
    const a = decodeReceipt(text).action;
    const asked = typeof a.asked === "string" ? parseTime(a.asked) : null;
    if (asked !== null) when = asked + 1000;
  } catch {
    /* verify reports the format problem */
  }
  const v = await verify(text, {
    expected: null,
    keys: cfg.keys.map((k) => k.key),
    rpIds: [...new Set(cfg.keys.map((k) => k.rpId))],
    origins: [...new Set(cfg.keys.map((k) => k.origin))],
    now: when,
  });
  for (const c of v.checks) say(`${c.status === "pass" ? "ok  " : c.status === "fail" ? "FAIL" : "skip"} ${c.id}: ${c.sentence}`);
  if (v.action) say(renderAction(v.action));
  say(v.ok ? "Every check passed, as of the time of the request." : "At least one check failed.");
  say(NOT_PROVEN);
  process.exit(v.ok ? 0 : 1);
}

/** Lifting the pause needs the person's fingerprint: a program can open its own terminal, so a terminal proves nothing. */
async function resume(): Promise<void> {
  requireTty("Resuming");
  const cfg = requireConfig();
  const o = await approve(() => selfAction(cfg, ["resume"]), cfg, { ignorePause: true });
  if (!o.ok) explain(o);
  saveRefusals({ count: 0, pausedUntil: 0 });
  say("Asking is allowed again.");
}

async function presence(args: string[]): Promise<void> {
  const [mode] = args;
  if (mode !== "required" && mode !== "off") return fail("Usage: araxia presence required|off");
  const cfg = requireConfig();
  if (mode === "off" && cfg.presence === "required") {
    requireTty("Turning presence off");
    await confirmSelf(cfg, ["presence", "off"]);
  }
  updateConfig((c) => void (c.presence = mode));
  say(mode === "required" ? "Presence is required. The band's bridge has to be running and answer READY each time something is carried out." : "Presence is off.");
}

async function guard(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  const cfg = requireConfig();
  const rule = rest.join(" ").trim();
  if (sub === "list") return void say(cfg.guard.join("\n"));
  if (rule === "") return fail('Usage: araxia guard list | add "<rule>" | rm "<rule>"');
  if (sub === "add") {
    updateConfig((c) => void (c.guard.includes(rule) || c.guard.push(rule)));
    return say(`Added "${rule}".`);
  }
  if (sub === "rm") {
    requireTty("Removing a rule");
    await confirmSelf(cfg, ["guard", "rm", rule]);
    updateConfig((c) => void (c.guard = c.guard.filter((r) => r !== rule)));
    return say(`Removed "${rule}".`);
  }
  fail("Usage: araxia guard list|add|rm <rule>");
}

async function forget(args: string[]): Promise<void> {
  requireTty("Forgetting");
  if (!args.includes("--yes")) return fail(`This deletes every pinned key, secret and log in the araxia folder. Run: ${invocation()} forget --yes`);
  const cfg = loadConfig();
  if (cfg) await confirmSelf(cfg, ["forget"]);
  say(removeHook() ? "Removed the Claude Code hook." : "No Claude Code hook was installed by araxia.");
  rmSync(stateDir(), { recursive: true, force: true });
  say("Forgot everything in the araxia folder.");
}

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);
  try {
    switch (cmd) {
      case "setup": return await setup(args);
      case "pair": return await pair(args);
      case "repair": return await repair(args);
      case "run": return await run(args);
      case "request": return await request(args);
      case "secret": return await secret(args);
      case "guard": return await guard(args);
      case "forget": return await forget(args);
      case "verify": return await verifyCommand(args);
      case "export": return exportCommand(args);
      case "presence": return await presence(args);
      case "resume": return await resume();
      case "log": return showLog();
      case "hash": return void process.stdout.write(`${pageHash()}\n`);
      case "status": {
        const c = loadConfig();
        const broken = hookProblem();
        if (broken) say(broken);
        return say(c ? `Set up. Executor ${c.executor}. Keys: ${c.keys.map((k) => `${k.via} (${k.key.alg})`).join(", ") || "none"}. Presence: ${c.presence}. Port ${c.port}. Site: ${c.site ?? "none"}.` : `Not set up. Run: ${invocation()} setup`);
      }
      case "hook": {
        let out: object | null;
        try {
          out = (await handleHook(await readStdin(), process.argv[1] ?? "")).output;
        } catch (e) {
          out = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `araxia failed, so it blocked the call: ${e instanceof Error ? e.message : "error"}` } };
        }
        if (out) process.stdout.write(JSON.stringify(out) + "\n");
        return;
      }
      case undefined: case "help": case "--help": case "-h": return void say(USAGE);
      default: return fail(`Unknown command "${cmd}". Run araxia help.`);
    }
  } catch (e) {
    if (e instanceof StateError || e instanceof PlanError || e instanceof RequestError) return fail(e.message);
    throw e;
  }
}

await main();
