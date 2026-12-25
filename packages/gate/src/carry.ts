import { spawn } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeReceipt, verify, type RunAction } from "@araxia/core";
import { allowRecordedFromEnv, checkPresence } from "./presence.js";
import { cleanEnv, differs, type RunPlan } from "./plan.js";
import { appendLog, claimNonce, requireConfig, stateDir, ticketFile, type Config } from "./state.js";
import { say } from "./terminal.js";

export interface Ticket {
  action: RunAction;
  /** The receipt as text. */
  receipt: string;
  plan: RunPlan;
}

/** Asks the band bridge on this machine. Presence can only stop an action, never allow one. */
export async function presenceProblem(cfg: Config, home = stateDir()): Promise<string | null> {
  if (cfg.presence !== "required") return null;
  const verdict = await checkPresence({ socketPath: join(home, "band.sock"), allowRecorded: allowRecordedFromEnv() });
  return verdict.ok ? null : `This machine requires the band to be on your wrist, and ${verdict.reason}.`;
}

export interface Carried {
  ran: boolean;
  /** Exit code of the command, or 1 when it did not run. */
  code: number;
  sentence?: string;
}

/**
 * Checks the receipt against the action, claims the nonce, looks at the machine one more time and runs
 * exactly the approved argument list without a shell.
 */
export async function carryRun(ticket: Ticket, cfg = requireConfig(), home = stateDir()): Promise<Carried> {
  const blocked = (sentence: string, nonce?: string): Carried => {
    appendLog({ event: "blocked", detail: sentence, ...(nonce !== undefined ? { nonce } : {}) }, home);
    return { ran: false, code: 1, sentence };
  };
  const { action } = ticket;
  const receipt = decodeReceipt(ticket.receipt);
  const key = cfg.keys.find((k) => k.key.credentialId === receipt.response.credentialId);
  const verdict = await verify(ticket.receipt, {
    expected: action,
    keys: key ? [key.key] : [],
    rpIds: key ? [key.rpId] : [],
    origins: key ? [key.origin] : [],
    now: Date.now(),
  });
  if (!verdict.ok) return blocked(`The approval does not hold: ${verdict.checks.filter((c) => c.status === "fail").map((c) => c.sentence).join(" ")}`);
  if (action.for !== cfg.executor) return blocked("This approval was made for a different machine.");
  const presence = await presenceProblem(cfg, home);
  if (presence) return blocked(presence);
  if (realpathSync(process.cwd()) !== action.cwd) return blocked(`This approval is for the folder ${action.cwd}, and the command was started somewhere else.`);

  if (!claimNonce(action.nonce, home)) return blocked("This approval was already used. Each approval works once.", action.nonce);
  writeFileSync(join(home, "receipts", `${action.nonce}.receipt`), ticket.receipt + "\n", { mode: 0o600 });
  appendLog({ event: "ran", kind: "run", summary: action.argv.join(" "), nonce: action.nonce }, home);

  const why = differs(ticket.plan, process.env);
  if (why) {
    appendLog({ event: "blocked", detail: `changed after approval: ${why}`, nonce: action.nonce }, home);
    return { ran: false, code: 1, sentence: `Not run. Since you approved, ${why}. The approval is spent; ask again.` };
  }
  const { env, removed } = cleanEnv(process.env);
  if (removed.length > 0) say(`araxia removed from the environment: ${removed.join(", ")}`);
  const [program, ...args] = action.argv;
  const code = await new Promise<number>((resolve) => {
    const child = spawn(realpathSync(program!), args, { argv0: program!, cwd: action.cwd, env, stdio: "inherit", shell: false });
    child.on("error", (e) => {
      say(`araxia could not start the command: ${e.message}`);
      resolve(126);
    });
    child.on("exit", (c, signal) => resolve(c ?? (signal ? 128 + (({ SIGINT: 2, SIGTERM: 15, SIGKILL: 9, SIGHUP: 1 } as Record<string, number>)[signal] ?? 1) : 1)));
  });
  appendLog({ event: "finished", detail: `exit ${code}`, nonce: action.nonce }, home);
  return { ran: true, code };
}

export function loadTicket(nonce: string): Ticket {
  return JSON.parse(readFileSync(ticketFile(nonce), "utf8")) as Ticket;
}

export function saveTicket(t: Ticket): void {
  writeFileSync(ticketFile(t.action.nonce), JSON.stringify(t), { mode: 0o600 });
}
