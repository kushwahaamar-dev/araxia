import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./state.js";

export const HOOK_MATCHER = "Bash|Read|Grep|Glob|Write|Edit|MultiEdit|NotebookEdit";

function settingsFile(): string {
  return join(process.env.HOME ?? "", ".claude", "settings.json");
}

export const claudeIsHere = (): boolean => existsSync(join(process.env.HOME ?? "", ".claude"));

interface Settings {
  hooks?: { PreToolUse?: { matcher?: string; hooks?: { type?: string; command?: string; args?: string[]; timeout?: number; onFailure?: string }[] }[] };
}

/** Where the hook points: a copy of this bundle and the page, kept in araxia's own folder so npx's cache can be cleared. */
export function installBundle(home: string): string {
  // npx starts the program through a link in node_modules/.bin, so follow it to the real file
  const self = realpathSync(process.argv[1] ?? "");
  if (!self.endsWith(".mjs")) throw new Error("The hook can only be installed from the built araxia command (araxia.mjs).");
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  copyFileSync(self, join(bin, "araxia.mjs"));
  const page = new URL("./approve.html", `file://${self}`);
  copyFileSync(page, join(bin, "approve.html"));
  return join(bin, "araxia.mjs");
}

export function hookEntry(bundle: string): NonNullable<NonNullable<Settings["hooks"]>["PreToolUse"]>[number] {
  return {
    matcher: HOOK_MATCHER,
    hooks: [{ type: "command", command: process.execPath, args: [bundle, "hook"], timeout: 900, onFailure: "block" }],
  };
}

export function hookLines(bundle: string): string {
  return JSON.stringify({ hooks: { PreToolUse: [hookEntry(bundle)] } }, null, 2);
}

function load(): { data: Settings & Record<string, unknown>; text: string } {
  const file = settingsFile();
  const text = existsSync(file) ? readFileSync(file, "utf8") : "{}";
  return { data: JSON.parse(text) as Settings & Record<string, unknown>, text };
}

const isOurs = (e: { hooks?: { args?: string[] }[] }): boolean => (e.hooks ?? []).some((h) => (h.args ?? []).some((a) => a.endsWith("araxia.mjs")) && (h.args ?? []).includes("hook"));

export function addHook(bundle: string): "added" | "updated" | "present" {
  const { data } = load();
  const list = (data.hooks ??= {}).PreToolUse ??= [];
  const ours = list.find(isOurs);
  if (ours?.matcher === HOOK_MATCHER) return "present";
  // an older install watched fewer tools
  if (ours) ours.matcher = HOOK_MATCHER;
  else list.push(hookEntry(bundle));
  mkdirSync(join(process.env.HOME ?? "", ".claude"), { recursive: true });
  writeFileAtomic(settingsFile(), JSON.stringify(data, null, 2) + "\n");
  return ours ? "updated" : "added";
}

export function removeHook(): boolean {
  if (!existsSync(settingsFile())) return false;
  const { data } = load();
  const list = data.hooks?.PreToolUse;
  if (!list?.some(isOurs)) return false;
  data.hooks!.PreToolUse = list.filter((e) => !isOurs(e));
  writeFileSync(settingsFile(), JSON.stringify(data, null, 2) + "\n");
  return true;
}
