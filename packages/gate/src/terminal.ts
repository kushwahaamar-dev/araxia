import { spawn } from "node:child_process";
import { describe, type Action } from "@araxia/core";
import qrcode from "qrcode-generator";

/** Everything the gate says to the person goes to stderr, so a command's own output stays clean. */
export const say = (text: string): void => void process.stderr.write(`${text}\n`);

export function renderAction(action: Action): string {
  const out: string[] = [""];
  for (const row of describe(action)) {
    if (row.key === "kind") {
      out.push(`  ${row.lines[0]}`, "");
      continue;
    }
    out.push(`  ${row.label}:`);
    // one argument per line: a line break inside an argument is written out, so it cannot pass for another argument
    if (row.key === "argv") for (const line of row.lines) out.push(`      ${line.replaceAll("\n", "\\n")}`);
    else for (const line of row.lines) for (const part of line.split("\n")) out.push(`      ${part}`);
  }
  out.push("");
  return out.join("\n");
}

export function renderQr(text: string): string {
  const qr = qrcode(0, "L");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const dark = (r: number, c: number): boolean => r >= 0 && r < n && c >= 0 && c < n && qr.isDark(r, c);
  const lines: string[] = [];
  for (let r = -2; r < n + 2; r += 2) {
    let line = "";
    for (let c = -2; c < n + 2; c++) {
      const top = dark(r, c);
      const bottom = dark(r + 1, c);
      line += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
    }
    lines.push(line);
  }
  // Light modules are printed as spaces, so the code needs a dark-on-light terminal. Invert for dark terminals.
  return lines.map((l) => [...l].map((ch) => ({ "█": " ", "▀": "▄", "▄": "▀", " ": "█" })[ch] ?? ch).join("")).join("\n");
}

export function summarize(action: Action): string {
  if (action.kind === "run") return action.argv.join(" ");
  if (action.kind === "request") return `${action.method} ${action.url}`;
  return `${action.amount} ${action.currency} to ${action.payee}`;
}

export function openInBrowser(url: string): void {
  if (process.env.ARAXIA_OPEN === "never") return;
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  try {
    const child = spawn(cmd, [url], { stdio: "ignore", detached: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    /* the person can open the link by hand */
  }
}
