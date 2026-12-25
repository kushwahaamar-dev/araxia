import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../approve.html", import.meta.url), "utf8");
const b64 = (s: string): string => createHash("sha256").update(s).digest("base64");

describe("approve.html", () => {
  it("is one file whose published hash matches", () => {
    const published = readFileSync(new URL("../approve.sha256", import.meta.url), "utf8").trim();
    expect(createHash("sha256").update(html).digest("hex")).toBe(published);
  });

  it("carries a content security policy that allows exactly its own script and style", () => {
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)![1]!;
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
    expect(csp).toContain(`script-src 'sha256-${b64(script)}'`);
    expect(csp).toContain(`style-src 'sha256-${b64(style)}'`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
  });

  it("loads nothing from anywhere else", () => {
    const withoutData = html.replace(/data:[^")]+/g, "");
    expect(withoutData).not.toMatch(/<(link|img|iframe|object|embed)\b/i);
    expect(withoutData).not.toMatch(/<script\s+src=/i);
    expect(withoutData.replaceAll("http://www.w3.org/2000/svg", "")).not.toMatch(/https?:\/\/(?!localhost)/);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).not.toMatch(/innerHTML|document\.write|eval\(/);
  });
});
