import type { Json } from "./json.js";

export const ACTION_VERSION = 2;
export const KINDS = ["run", "request", "pay"] as const;
export type Kind = (typeof KINDS)[number];

export interface Common {
  v: 2;
  for: string;
  nonce: string;
  asked: string;
  until: string;
}
export interface RunAction extends Common {
  kind: "run";
  argv: string[];
  cwd: string;
  commit: string;
  dirty: string[];
  script: string;
  scriptSha256: string;
}
export interface RequestAction extends Common {
  kind: "request";
  method: string;
  url: string;
  headers: string[];
  body: string;
  secrets: string[];
}
export interface PayAction extends Common {
  kind: "pay";
  payee: string;
  amount: string;
  currency: string;
  memo: string;
}
export type Action = RunAction | RequestAction | PayAction;

export type Loud = "loud" | "plain" | "quiet";

export interface FieldSpec {
  key: string;
  label: string;
  /** How much room the field gets: loud is the largest thing on the page. */
  loud: Loud;
  shape: "text" | "list" | "enum" | "time";
  /** Text (or each list item) may hold line breaks and tabs. */
  multiline?: boolean;
  /** A list must have at least one item. */
  required?: boolean;
  /** Text may not be empty. */
  nonEmpty?: boolean;
  pattern?: RegExp;
  options?: readonly string[];
  /** What a person reads when the value is empty. */
  empty?: string;
}

const COMMIT = /^([0-9a-f]{40}|none)$/;
const SHA256 = /^([0-9a-f]{64}|none)$/;

/**
 * The only place that says how an action is shown. The approval page, the gate's
 * terminal prompt and the verify page all render describe(), so none can hide a field.
 */
export const FIELDS: Record<Kind, { title: string; fields: readonly FieldSpec[] }> = {
  run: {
    title: "Run a command",
    fields: [
      { key: "argv", label: "Command, one argument per line", loud: "loud", shape: "list", multiline: true, required: true },
      { key: "dirty", label: "Files that differ from the commit", loud: "plain", shape: "list", empty: "None" },
      { key: "cwd", label: "In folder", loud: "plain", shape: "text", nonEmpty: true },
      { key: "commit", label: "Git commit", loud: "plain", shape: "text", pattern: COMMIT, empty: "none" },
      { key: "script", label: "Script the command would run", loud: "plain", shape: "text", empty: "none" },
      { key: "scriptSha256", label: "Script fingerprint", loud: "quiet", shape: "text", pattern: SHA256 },
    ],
  },
  request: {
    title: "Send a web request",
    fields: [
      { key: "method", label: "Method", loud: "loud", shape: "enum", options: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
      { key: "url", label: "Address", loud: "loud", shape: "text", nonEmpty: true },
      { key: "headers", label: "Headers", loud: "plain", shape: "list", empty: "None" },
      { key: "body", label: "Body", loud: "plain", shape: "text", multiline: true, empty: "Empty" },
      { key: "secrets", label: "Secrets the gate adds, by name", loud: "plain", shape: "list", empty: "None" },
    ],
  },
  pay: {
    title: "Pay",
    fields: [
      { key: "amount", label: "Amount", loud: "loud", shape: "text", pattern: /^(0|[1-9]\d{0,14})(\.\d{1,8})?$/ },
      { key: "currency", label: "Currency", loud: "loud", shape: "text", pattern: /^[A-Z]{3,10}$/ },
      { key: "payee", label: "Pay to", loud: "loud", shape: "text", nonEmpty: true },
      { key: "memo", label: "For", loud: "plain", shape: "text", empty: "No note" },
    ],
  },
};

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export const COMMON_FIELDS: readonly FieldSpec[] = [
  { key: "asked", label: "Asked at", loud: "quiet", shape: "time" },
  { key: "until", label: "Valid until", loud: "quiet", shape: "time" },
  { key: "for", label: "Executor", loud: "quiet", shape: "text", pattern: /^[A-Za-z0-9_-]{8,64}$/ },
  { key: "nonce", label: "Single-use number", loud: "quiet", shape: "text", pattern: /^[A-Za-z0-9_-]{43}$/ },
];

export function isKind(x: unknown): x is Kind {
  return typeof x === "string" && (KINDS as readonly string[]).includes(x);
}

export function parseTime(s: string): number | null {
  if (!TIME.test(s)) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 19) + "Z" !== s ? null : ms;
}

export interface Problem {
  /** Field name, or null when the problem is with the action as a whole. */
  field: string | null;
  sentence: string;
}

// Characters a person cannot read as themselves: controls, format and private-use characters,
// line and paragraph separators, spaces that are not a plain space, and a few invisible letters.
// eslint-disable-next-line no-misleading-character-class -- the combining and joiner characters are the point
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{Zs}\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180D\u2800\u3164\uFE00-\uFE0F\uFFA0\u{E0100}-\u{E01EF}]/u;
/** Latin letters that are drawn like ordinary ones: the phonetic alphabet, small capitals, the dotless i. */
const LATIN_LOOKALIKE = /[\u0131\u0138\u0250-\u02AF\u1D00-\u1DBF]/u;
const CONFUSABLE_SCRIPTS = [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u, /\p{Script=Armenian}/u, /\p{Script=Cherokee}/u, /\p{Script=Coptic}/u];

/** Letters of another alphabet that are drawn like Latin ones. A whole word made only of these reads as a Latin word. */
const LOOKALIKES: readonly { name: string; script: RegExp; letters: RegExp }[] = [
  { name: "Cyrillic", script: /\p{Script=Cyrillic}/u, letters: /^[АаВЕеКкМНОоРрСсТУуХхІіЈјЅѕ]+$/u },
  { name: "Greek", script: /\p{Script=Greek}/u, letters: /^[ΑΒΕΖΗΙΚΜΝΟΡΤΥΧοανυικρχ]+$/u },
];

function isAllowedWhitespace(ch: string, multiline: boolean): boolean {
  return ch === " " || (multiline && (ch === "\n" || ch === "\t"));
}

/** Problems that stop a piece of text from being read as it is written. */
export function textProblems(text: string, multiline = false): string[] {
  const out: string[] = [];
  const hidden = [...text].filter((ch) => HIDDEN.test(ch) && !isAllowedWhitespace(ch, multiline));
  if (hidden.length > 0) {
    out.push(`contains characters that cannot be read as written: ${[...new Set(hidden)].map(codePointLabel).join(" ")}`);
  }
  const phonetic = [...text].filter((ch) => LATIN_LOOKALIKE.test(ch));
  if (phonetic.length > 0) {
    out.push(`contains letters that are drawn like ordinary ones: ${[...new Set(phonetic)].map(codePointLabel).join(" ")}`);
  }
  for (const word of text.split(/[^\p{L}\p{M}]+/u)) {
    const seen = CONFUSABLE_SCRIPTS.filter((re) => re.test(word));
    if (seen.length > 1) {
      out.push(`mixes alphabets inside the word "${visible(word)}", which can imitate another word`);
      break;
    }
    const alike = LOOKALIKES.find((a) => a.letters.test(word) && a.script.test(word));
    if (alike) {
      out.push(`is written in ${alike.name} letters that look like Latin ones ("${visible(word)}")`);
      break;
    }
  }
  return out;
}

export function codePointLabel(ch: string): string {
  return `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`;
}

/** Text with every character a person could not see replaced by its code point. */
export function visible(text: string, multiline = false): string {
  return [...text].map((ch) => (HIDDEN.test(ch) && !isAllowedWhitespace(ch, multiline) ? codePointLabel(ch) : ch)).join("");
}

function specsFor(kind: Kind): readonly FieldSpec[] {
  return [...FIELDS[kind].fields, ...COMMON_FIELDS];
}

function isStringList(x: unknown): x is string[] {
  return Array.isArray(x) && x.every((i) => typeof i === "string");
}

function fieldProblems(spec: FieldSpec, value: unknown): string[] {
  const ml = spec.multiline ?? false;
  if (spec.shape === "list") {
    if (!isStringList(value)) return ["must be a list of text"];
    if (spec.required && value.length === 0) return ["must not be empty"];
    return value.flatMap((item, i) => {
      const own = textProblems(item, ml).map((p) => `item ${i + 1} ${p}`);
      return spec.required && i === 0 && item === "" ? [...own, "the first item must not be empty"] : own;
    });
  }
  if (typeof value !== "string") return ["must be text"];
  if (spec.shape === "enum") return spec.options?.includes(value) ? [] : [`must be one of ${spec.options?.join(", ") ?? ""}`];
  if (spec.shape === "time") return parseTime(value) === null ? ["must be a UTC time like 2026-01-31T09:30:00Z"] : [];
  const out: string[] = [];
  if (spec.nonEmpty && value === "") out.push("must not be empty");
  if (spec.pattern && !spec.pattern.test(value)) out.push("is not in the expected form");
  return [...out, ...textProblems(value, ml)];
}

function urlProblems(url: string): string[] {
  if (!/^[\x21-\x7e]+$/.test(url)) return ["must be ASCII with no spaces; percent-encode anything else"];
  if (url.includes("\\")) return ["must not contain a backslash, which browsers and servers read as a slash"];
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return ["is not a valid address"];
  }
  const out: string[] = [];
  const path = url.replace(/^[a-z]+:\/\/[^/?#]*/i, "").split(/[?#]/)[0]!;
  if (path.split("/").some((seg) => /^(\.|%2e){1,2}$/i.test(seg))) out.push("must not contain . or .. path segments, because the request goes to the folded path");
  if (u.protocol !== "https:" && u.protocol !== "http:") out.push("must start with http or https");
  if (u.username !== "" || u.password !== "") out.push("must not carry a user name or password before the host");
  return out;
}

const PLACEHOLDER = /\{\{([A-Za-z0-9_.-]+)\}\}/g;

function placeholderProblems(a: RequestAction): string[] {
  const used = new Set([a.url, ...a.headers, a.body].flatMap((t) => [...t.matchAll(PLACEHOLDER)].map((m) => m[1]!)));
  const listed = new Set(a.secrets);
  const out: string[] = [];
  for (const n of used) if (!listed.has(n)) out.push(`{{${n}}} is used but not listed under secrets`);
  for (const n of listed) if (!used.has(n)) out.push(`secret ${n} is listed but never used`);
  return out;
}

/**
 * Everything that would stop a person from seeing the action exactly as it is:
 * unknown kind or fields, wrong types, hidden or direction-changing characters,
 * look-alike alphabets, addresses that mislead. An empty list means every field can be shown.
 */
export function actionProblems(x: unknown): Problem[] {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return [{ field: null, sentence: "The action is not an object." }];
  const obj = x as Record<string, unknown>;
  if (!isKind(obj.kind)) return [{ field: "kind", sentence: "This kind of action is not one this page knows how to show." }];
  const kind = obj.kind;
  const specs = specsFor(kind);
  const problems: Problem[] = [];
  const add = (field: string | null, sentence: string): void => void problems.push({ field, sentence });

  if (obj.v !== ACTION_VERSION) add("v", `The format version must be ${ACTION_VERSION}.`);
  const known = new Set(["kind", "v", ...specs.map((s) => s.key)]);
  for (const key of Object.keys(obj)) {
    if (!known.has(key)) add(key, `The field "${visible(key)}" is not part of a ${kind} action, so it cannot be shown.`);
  }
  for (const spec of specs) {
    if (!(spec.key in obj)) add(spec.key, `The field "${spec.label}" is missing.`);
    else for (const why of fieldProblems(spec, obj[spec.key])) add(spec.key, `${spec.label} ${why}.`);
  }
  if (problems.length > 0) return problems;

  const a = x as Action;
  if (parseTime(a.until)! <= parseTime(a.asked)!) add("until", "Valid until is not after Asked at.");
  if (a.kind === "request") {
    for (const why of urlProblems(a.url)) add("url", `Address ${why}.`);
    for (const why of placeholderProblems(a)) add("secrets", `${why}.`);
  }
  return problems;
}

export interface Row {
  key: string;
  label: string;
  loud: Loud;
  /** Lines to show in order. May hold line breaks and tabs only when the field allows them. */
  lines: string[];
}

/** The rows of an action in display order: what it is, the details, then the fine print. */
export function describe(action: Action): Row[] {
  const values = action as unknown as Record<string, Json>;
  const rows: Row[] = [{ key: "kind", label: "What", loud: "loud", lines: [FIELDS[action.kind].title] }];
  for (const spec of specsFor(action.kind)) {
    const raw = values[spec.key] as string | string[];
    const ml = spec.multiline ?? false;
    let lines = (Array.isArray(raw) ? raw : [raw]).map((t) => visible(t, ml));
    if (lines.length === 0 || (lines.length === 1 && lines[0] === "" && spec.empty !== undefined)) lines = [spec.empty ?? ""];
    rows.push({ key: spec.key, label: spec.label, loud: spec.loud, lines });
  }
  rows.push({ key: "v", label: "Format version", loud: "quiet", lines: [String(action.v)] });
  return rows;
}
