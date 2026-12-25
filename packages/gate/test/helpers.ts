import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunAction } from "@araxia/core";
import { assertion, newKey, type SoftKey } from "../../core/test/authenticator.js";
import { challengeFor, encodeReceipt, type JsonObject } from "@araxia/core";
import { commonFields } from "../src/ask.js";
import type { Ticket } from "../src/carry.js";
import { planRun } from "../src/plan.js";
import { defaultConfig, ensureState, saveConfig, type Config } from "../src/state.js";

const scratch = process.env.ARAXIA_SCRATCH ?? tmpdir();

export const tempDir = (name: string): string => realpathSync(mkdtempSync(join(scratch, `${name}-`)));

export interface Rig {
  home: string;
  cfg: Config;
  signer: SoftKey;
}

/** A fresh state folder (never the real one) with one pinned software key. */
export async function rig(): Promise<Rig> {
  const home = join(tempDir("home"), ".araxia");
  process.env.ARAXIA_HOME = home;
  ensureState(home);
  const signer = await newKey("ES256");
  const cfg = defaultConfig();
  cfg.keys.push({ key: signer.key, via: "local", rpId: "araxia.test", origin: "https://araxia.test", addedAt: "2026-12-25T10:00:00Z" });
  saveConfig(cfg, home);
  return { home, cfg, signer };
}

export function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
}

export function repo(files: Record<string, string>): string {
  const dir = tempDir("repo");
  git(dir, "init", "-q", "-b", "main");
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

/** What the person's fingerprint would have produced for this command, made with a software key. */
export async function approvedTicket(r: Rig, argv: string[], cwd: string, over: Partial<RunAction> = {}): Promise<Ticket> {
  const plan = planRun(argv, cwd, process.env);
  const action: RunAction = { ...commonFields(r.cfg), kind: "run", ...plan.fields, ...over };
  const response = await assertion(r.signer, await challengeFor(action as unknown as JsonObject), { rpId: "araxia.test", origin: "https://araxia.test" });
  return { action, receipt: encodeReceipt({ action: action as unknown as JsonObject, response }), plan };
}
