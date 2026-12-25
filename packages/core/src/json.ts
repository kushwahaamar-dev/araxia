export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

const MAX_DEPTH = 64;

class Parser {
  private at = 0;
  constructor(private readonly text: string) {}

  parse(): Json {
    const value = this.value(0);
    if (this.at !== this.text.length) this.fail("extra data after the JSON value");
    return value;
  }

  private fail(why: string): never {
    throw new SyntaxError(`${why} at position ${this.at}`);
  }

  private space(): void {
    while (" \t\n\r".includes(this.text[this.at] ?? "x")) this.at++;
  }

  private value(depth: number): Json {
    if (depth > MAX_DEPTH) this.fail("nesting too deep");
    this.space();
    const c = this.text[this.at];
    let out: Json;
    if (c === "{") out = this.object(depth);
    else if (c === "[") out = this.array(depth);
    else if (c === '"') out = this.string();
    else if (c === "-" || (c !== undefined && c >= "0" && c <= "9")) out = this.number();
    else out = this.literal();
    this.space();
    return out;
  }

  private literal(): Json {
    for (const [word, v] of [["true", true], ["false", false], ["null", null]] as const) {
      if (this.text.startsWith(word, this.at)) {
        this.at += word.length;
        return v;
      }
    }
    return this.fail("unexpected character");
  }

  private number(): number {
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(this.text.slice(this.at, this.at + 400));
    if (!m) this.fail("bad number");
    this.at += m[0].length;
    const n = Number(m[0]);
    if (!Number.isFinite(n)) this.fail("number out of range");
    return n;
  }

  private string(): string {
    this.at++;
    let out = "";
    for (;;) {
      const c = this.text[this.at++];
      if (c === undefined) this.fail("unterminated string");
      if (c === '"') break;
      if (c < " ") this.fail("raw control character in string");
      if (c !== "\\") {
        out += c;
        continue;
      }
      const e = this.text[this.at++];
      const simple: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
      const plain = e === undefined ? undefined : simple[e];
      if (plain !== undefined) out += plain;
      else if (e === "u") {
        const hex = this.text.slice(this.at, this.at + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail("bad \\u escape");
        this.at += 4;
        out += String.fromCharCode(parseInt(hex, 16));
      } else this.fail("bad escape");
    }
    if (!isWellFormed(out)) this.fail("unpaired surrogate in string");
    return out;
  }

  private array(depth: number): Json[] {
    this.at++;
    const out: Json[] = [];
    this.space();
    if (this.text[this.at] === "]") {
      this.at++;
      return out;
    }
    for (;;) {
      out.push(this.value(depth + 1));
      const c = this.text[this.at++];
      if (c === "]") return out;
      if (c !== ",") this.fail("expected , or ]");
    }
  }

  private object(depth: number): JsonObject {
    this.at++;
    // no prototype, so a key named __proto__ is an ordinary key
    const out = Object.create(null) as JsonObject;
    this.space();
    if (this.text[this.at] === "}") {
      this.at++;
      return out;
    }
    for (;;) {
      this.space();
      if (this.text[this.at] !== '"') this.fail("expected a string key");
      const key = this.string();
      if (key in out) this.fail(`duplicate key "${key}"`);
      this.space();
      if (this.text[this.at++] !== ":") this.fail("expected :");
      out[key] = this.value(depth + 1);
      const c = this.text[this.at++];
      if (c === "}") return out;
      if (c !== ",") this.fail("expected , or }");
    }
  }
}

function isWellFormed(s: string): boolean {
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
}

/** Strict JSON: rejects duplicate keys, trailing data, unpaired surrogates, depth over 64. */
export function parseJson(text: string): Json {
  return new Parser(text).parse();
}

/** RFC 8785 canonical form. Throws for values JSON cannot carry. */
export function canonicalize(value: Json): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new TypeError("not a JSON number");
      return String(value); // ECMAScript number-to-string is what RFC 8785 asks for; -0 gives "0"
    case "string":
      if (!isWellFormed(value)) throw new TypeError("string has an unpaired surrogate");
      return JSON.stringify(value);
    default:
      break;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  // default sort compares UTF-16 code units, which is the order RFC 8785 requires
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${canonicalize(k)}:${canonicalize(value[k]!)}`).join(",")}}`;
}
