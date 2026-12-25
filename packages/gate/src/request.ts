import { readFileSync } from "node:fs";
import { actionProblems, decodeReceipt, verify, type RequestAction } from "@araxia/core";
import { commonFields } from "./ask.js";
import { presenceProblem } from "./carry.js";
import { appendLog, claimNonce, loadSecrets, stateDir, type Config } from "./state.js";

const PLACEHOLDER = /\{\{([A-Za-z0-9_.-]+)\}\}/g;
const MAX_RESPONSE = 1024 * 1024;

export class RequestError extends Error {}

export function parseRequestArgs(args: string[]): { method: string; url: string; headers: string[]; body: string } {
  const positional: string[] = [];
  const headers: string[] = [];
  let body = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--header" || a === "-H") headers.push(args[++i] ?? "");
    else if (a === "--data" || a === "-d") {
      const v = args[++i] ?? "";
      body = v.startsWith("@") ? readFileSync(v.slice(1), "utf8") : v;
    } else if (a.startsWith("-")) throw new RequestError(`Unknown option ${a}.`);
    else positional.push(a);
  }
  const [method, url, ...extra] = positional;
  if (method === undefined || url === undefined || extra.length > 0) throw new RequestError("Usage: araxia request <METHOD> <url> [--header 'Name: value']... [--data text|@file]");
  return { method: method.toUpperCase(), url, headers, body };
}

export function buildRequest(cfg: Config, args: string[], secretNames: readonly string[]): RequestAction {
  const r = parseRequestArgs(args);
  const used = new Set([r.url, ...r.headers, r.body].flatMap((t) => [...t.matchAll(PLACEHOLDER)].map((m) => m[1]!)));
  const authority = /^https?:\/\/[^/?#]*/.exec(r.url)?.[0] ?? "";
  if (authority.includes("{{")) throw new RequestError("A secret cannot be part of the host name, because the person approves the host.");
  for (const n of used) if (!secretNames.includes(n)) throw new RequestError(`The secret ${n} is not stored. Add it with: araxia secret set ${n}`);
  const action: RequestAction = { ...commonFields(cfg), kind: "request", method: r.method, url: r.url, headers: r.headers, body: r.body, secrets: [...used].sort() };
  const problems = actionProblems(action);
  if (problems.length > 0) throw new RequestError(`This request cannot be shown plainly: ${problems.map((p) => p.sentence).join(" ")}`);
  return action;
}

/** Every way a server is likely to repeat a value back: as is, in a URL or form, in base64 (also inside a longer base64 string, as Basic authentication has it), in hex and in JSON. */
export function spellings(value: string): string[] {
  const bytes = Buffer.from(value, "utf8");
  const out = new Set<string>([value, encodeURIComponent(value), encodeURIComponent(value).replaceAll("%20", "+"), JSON.stringify(value).slice(1, -1), bytes.toString("hex")]);
  for (const [k, drop] of [[0, 0], [1, 2], [2, 3]] as const) {
    const whole = Buffer.concat([Buffer.alloc(k), bytes]);
    const core = whole.toString("base64").replace(/=+$/, "").slice(drop, (whole.length % 3 === 0 ? undefined : -1));
    out.add(core);
    out.add(core.replaceAll("+", "-").replaceAll("/", "_"));
  }
  return [...out].filter((t) => t.length >= Math.min(value.length, 6)).sort((a, b) => b.length - a.length);
}

export interface Sent {
  status: number;
  body: string;
}

/** Puts the secrets in at the last moment and sends the request once. Secrets are removed from what comes back. */
export async function sendApproved(cfg: Config, action: RequestAction, receiptText: string, home = stateDir()): Promise<Sent> {
  const receipt = decodeReceipt(receiptText);
  const key = cfg.keys.find((k) => k.key.credentialId === receipt.response.credentialId);
  const verdict = await verify(receiptText, { expected: action, keys: key ? [key.key] : [], rpIds: key ? [key.rpId] : [], origins: key ? [key.origin] : [], now: Date.now() });
  if (!verdict.ok) throw new RequestError(`The approval does not hold: ${verdict.checks.filter((c) => c.status === "fail").map((c) => c.sentence).join(" ")}`);
  const presence = await presenceProblem(cfg, home);
  if (presence) throw new RequestError(presence);
  if (!claimNonce(action.nonce, home)) throw new RequestError("This approval was already used. Each approval works once.");
  appendLog({ event: "ran", kind: "request", summary: `${action.method} ${action.url}`, nonce: action.nonce }, home);

  const secrets = loadSecrets(home);
  const fill = (text: string, encode: boolean): string => text.replace(PLACEHOLDER, (_m, name: string) => {
      const value = secrets[name];
      if (value === undefined) throw new RequestError(`The secret ${name} is no longer stored.`);
      return encode ? encodeURIComponent(value) : value;
    });
  const headers = new Headers();
  for (const line of action.headers) {
    const at = line.indexOf(":");
    if (at < 1) throw new RequestError(`The header "${line}" has no name.`);
    headers.append(fill(line.slice(0, at), false).trim(), fill(line.slice(at + 1), false).trim());
  }
  const hasBody = action.body !== "" && action.method !== "GET";
  let status = 0;
  let text = "";
  try {
    const res = await fetch(fill(action.url, true), {
      method: action.method,
      headers,
      ...(hasBody ? { body: fill(action.body, false) } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    status = res.status;
    text = (await res.text()).slice(0, MAX_RESPONSE);
    if (status >= 300 && status < 400) text = `Redirect to ${res.headers.get("location") ?? "somewhere"} (not followed, because secrets were sent to the approved address only).\n${text}`;
  } catch (e) {
    appendLog({ event: "finished", detail: `failed: ${e instanceof Error ? e.message : "error"}`, nonce: action.nonce }, home);
    throw new RequestError(`The request failed: ${e instanceof Error ? e.message : "error"}`);
  }
  for (const name of action.secrets) {
    const value = secrets[name];
    if (value) for (const form of spellings(value)) text = text.split(form).join(`{{${name}}}`);
  }
  appendLog({ event: "finished", detail: `HTTP ${status}`, nonce: action.nonce }, home);
  return { status, body: text };
}
