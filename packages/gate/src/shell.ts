// A small shell reader. It does not run anything. It splits a command line into simple commands
// the way a POSIX shell would, including commands hidden inside $( ), backticks, quotes and heredocs.

export interface Word {
  text: string;
  /** The word contains an expansion whose value is not known here, such as $VAR. */
  dynamic: boolean;
}

export interface Parsed {
  commands: Word[][];
  /** Words that follow a redirection such as > or <, which belong to no command's argument list. */
  targets: Word[];
  /** Text a command can read from its standard input: here-document bodies and here-strings. */
  documents: string[];
  /** Reasons the text could not be read completely. Anything listed here counts as guarded. */
  opaque: string[];
}

const NAME = /[A-Za-z0-9_]/;
const MAX_DEPTH = 8;

function skipQuoted(src: string, i: number, quote: string): number {
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === "\\" && quote === '"') j++;
    else if (src[j] === quote) return j;
  }
  return -1;
}

/** Index of the parenthesis that closes the one at `open`, or -1. */
function matchParen(src: string, open: number): number {
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    const c = src[j]!;
    if (c === "\\") j++;
    else if (c === "'" || c === '"') {
      j = skipQuoted(src, j, c);
      if (j < 0) return -1;
    } else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return j;
  }
  return -1;
}

function matchBacktick(src: string, open: number): number {
  for (let j = open + 1; j < src.length; j++) {
    if (src[j] === "\\") j++;
    else if (src[j] === "`") return j;
  }
  return -1;
}

/** Finds $( ) and backtick substitutions in text that a shell would expand, such as an unquoted heredoc body. */
function substitutionsIn(text: string, out: Parsed, depth: number): void {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "$" && text[i + 1] === "(") {
      const end = matchParen(text, i + 1);
      if (end < 0) return void out.opaque.push("an unclosed $(");
      merge(out, parseShell(text.slice(i + 2, end), depth + 1));
      i = end;
    } else if (text[i] === "`") {
      const end = matchBacktick(text, i);
      if (end < 0) return void out.opaque.push("an unclosed backtick");
      merge(out, parseShell(text.slice(i + 1, end), depth + 1));
      i = end;
    }
  }
}

function merge(into: Parsed, from: Parsed): void {
  into.commands.push(...from.commands);
  into.targets.push(...from.targets);
  into.documents.push(...from.documents);
  into.opaque.push(...from.opaque);
}

export function parseShell(src: string, depth = 0): Parsed {
  const out: Parsed = { commands: [], targets: [], documents: [], opaque: [] };
  if (depth > MAX_DEPTH) {
    out.opaque.push("commands nested too deeply");
    return out;
  }
  let words: Word[] = [];
  let buf = "";
  let has = false;
  let dyn = false;
  let pattern = false;
  let skipNext = false;
  let hereString = false;
  const heredocs: { delim: string; strip: boolean; quoted: boolean }[] = [];

  // is there a , or .. before the next }, which makes {a,b} or {1..3}? The positions are remembered so a long line is read once.
  const nextAt = { close: -1, comma: -1, dots: -1 };
  const find = (needle: string, key: keyof typeof nextAt, from: number): number => {
    if (nextAt[key] < from) {
      const j = src.indexOf(needle, from);
      nextAt[key] = j < 0 ? Infinity : j;
    }
    return nextAt[key];
  };
  const braceList = (i: number): boolean => {
    const close = find("}", "close", i);
    return find(",", "comma", i) < close || find("..", "dots", i) < close;
  };

  const endWord = (): void => {
    if (has) {
      // [ and [[ are the test command, not a pattern
      const word = { text: buf, dynamic: dyn || (pattern && !/^\[\[?$|^\]\]?$/.test(buf)) };
      if (skipNext) {
        skipNext = false;
        if (hereString) out.documents.push(word.text);
        hereString = false;
        out.targets.push(word);
      } else words.push(word);
    }
    buf = "";
    has = false;
    dyn = false;
    pattern = false;
  };
  const endCommand = (): void => {
    endWord();
    if (words.length > 0) out.commands.push(words);
    words = [];
    skipNext = false;
    hereString = false;
  };

  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === " " || c === "\t") endWord();
    else if (c === "\n") {
      endCommand();
      for (const h of heredocs.splice(0)) {
        const body: string[] = [];
        for (i++; i < src.length; ) {
          let nl = src.indexOf("\n", i);
          if (nl < 0) nl = src.length;
          const line = src.slice(i, nl);
          i = nl + 1;
          if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim) break;
          body.push(line);
        }
        i--;
        out.documents.push(body.join("\n"));
        if (!h.quoted) substitutionsIn(body.join("\n"), out, depth);
      }
    } else if (c === ";" || c === "&" || c === "|" || c === "(" || c === ")") {
      endCommand();
    } else if (c === "#" && !has) {
      while (i < src.length && src[i] !== "\n") i++;
      i--;
    } else if (c === "\\") {
      if (src[i + 1] === "\n") i++;
      else {
        buf += src[i + 1] ?? "";
        has = true;
        i++;
      }
    } else if (c === "'") {
      const end = skipQuoted(src, i, "'");
      if (end < 0) return { commands: out.commands, targets: out.targets, documents: out.documents, opaque: [...out.opaque, "an unclosed quote"] };
      buf += src.slice(i + 1, end);
      has = true;
      i = end;
    } else if (c === '"') {
      const end = skipQuoted(src, i, '"');
      if (end < 0) return { commands: out.commands, targets: out.targets, documents: out.documents, opaque: [...out.opaque, "an unclosed quote"] };
      const inner = src.slice(i + 1, end);
      for (let j = 0; j < inner.length; j++) {
        const d = inner[j]!;
        if (d === "\\" && /[$`"\\\n]/.test(inner[j + 1] ?? "")) {
          if (inner[j + 1] !== "\n") buf += inner[j + 1] ?? "";
          j++;
        } else if (d === "$" && inner[j + 1] === "(") {
          const close = matchParen(inner, j + 1);
          if (close < 0) return { commands: out.commands, targets: out.targets, documents: out.documents, opaque: [...out.opaque, "an unclosed $("] };
          merge(out, parseShell(inner.slice(j + 2, close), depth + 1));
          buf += inner.slice(j, close + 1);
          dyn = true;
          j = close;
        } else if (d === "`") {
          const close = matchBacktick(inner, j);
          if (close < 0) return { commands: out.commands, targets: out.targets, documents: out.documents, opaque: [...out.opaque, "an unclosed backtick"] };
          merge(out, parseShell(inner.slice(j + 1, close), depth + 1));
          buf += inner.slice(j, close + 1);
          dyn = true;
          j = close;
        } else {
          if (d === "$" && /[A-Za-z_{0-9@*#?!$-]/.test(inner[j + 1] ?? "")) dyn = true;
          buf += d;
        }
      }
      has = true;
      i = end;
    } else if (c === "$" && src[i + 1] === "'") {
      // $'...' decodes escapes such as \x70, so the text here is not what the shell will see
      let end = i + 2;
      while (end < src.length && src[end] !== "'") end += src[end] === "\\" ? 2 : 1;
      if (end >= src.length) return { commands: out.commands, targets: out.targets, documents: out.documents, opaque: [...out.opaque, "an unclosed quote"] };
      buf += src.slice(i, end + 1);
      has = true;
      dyn = true;
      i = end;
    } else if (c === "$" && src[i + 1] === '"') {
      dyn = true;
      buf += c;
      has = true;
    } else if (c === "$" && src[i + 1] === "(") {
      const close = matchParen(src, i + 1);
      if (close < 0) return { commands: out.commands, targets: out.targets, documents: out.documents, opaque: [...out.opaque, "an unclosed $("] };
      merge(out, parseShell(src.slice(i + 2, close), depth + 1));
      buf += src.slice(i, close + 1);
      has = true;
      dyn = true;
      i = close;
    } else if (c === "`") {
      const close = matchBacktick(src, i);
      if (close < 0) return { commands: out.commands, targets: out.targets, documents: out.documents, opaque: [...out.opaque, "an unclosed backtick"] };
      merge(out, parseShell(src.slice(i + 1, close), depth + 1));
      buf += src.slice(i, close + 1);
      has = true;
      dyn = true;
      i = close;
    } else if (c === "$" && (NAME.test(src[i + 1] ?? "") || /[{@*#?!$-]/.test(src[i + 1] ?? ""))) {
      let j = i + 1;
      if (src[j] === "{") {
        const close = src.indexOf("}", j);
        j = close < 0 ? src.length - 1 : close;
      } else if (NAME.test(src[j]!)) while (NAME.test(src[j + 1] ?? "")) j++;
      buf += src.slice(i, j + 1);
      has = true;
      dyn = true;
      i = j;
    } else if (c === "<" || c === ">") {
      if (c === "<" && src[i + 1] === "<" && src[i + 2] !== "<") {
        let j = i + 2;
        const strip = src[j] === "-";
        if (strip) j++;
        while (src[j] === " " || src[j] === "\t") j++;
        let delim = "";
        let quoted = false;
        for (; j < src.length && !/[\s;&|()<>]/.test(src[j]!); j++) {
          if (src[j] === "'" || src[j] === '"' || src[j] === "\\") quoted = true;
          else delim += src[j] ?? "";
        }
        heredocs.push({ delim, strip, quoted });
        if (/^\d+$/.test(buf)) {
          buf = "";
          has = false;
        }
        endWord();
        i = j - 1;
        continue;
      }
      if (/^\d+$/.test(buf)) {
        buf = "";
        has = false;
      }
      endWord();
      if (src[i + 1] === "(") {
        const close = matchParen(src, i + 1);
        if (close < 0) return { commands: out.commands, targets: out.targets, documents: out.documents, opaque: [...out.opaque, "an unclosed process substitution"] };
        merge(out, parseShell(src.slice(i + 2, close), depth + 1));
        words.push({ text: src.slice(i, close + 1), dynamic: true });
        i = close;
      } else {
        hereString = c === "<" && src[i + 1] === "<" && src[i + 2] === "<";
        while (src[i + 1] === c || src[i + 1] === "&" || src[i + 1] === "|") i++;
        skipNext = true;
      }
    } else {
      if (c === "*" || c === "?" || c === "[") pattern = true;
      else if (c === "{" && braceList(i)) dyn = true;
      buf += c;
      has = true;
    }
  }
  endCommand();
  if (heredocs.length > 0) out.opaque.push("a heredoc that is never closed");
  return out;
}
