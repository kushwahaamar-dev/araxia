import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FIELDS, COMMON_FIELDS, KINDS, actionProblems, describe as describeAction, textProblems, visible, type Action } from "../src/index.js";
import { pay, request, run } from "./fixtures.js";

const problems = (a: unknown): string[] => actionProblems(a).map((p) => p.sentence);

describe("a plain action", () => {
  it.each([pay(), run(), request()])("has no problems: $kind", (a) => {
    expect(actionProblems(a)).toEqual([]);
  });

  it("shows every field of every kind, and nothing is shown twice", () => {
    for (const a of [pay(), run(), request()] as Action[]) {
      const rows = describeAction(a);
      const keys = rows.map((r) => r.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of Object.keys(a)) expect(keys).toContain(key);
      for (const row of rows) expect(row.lines.length).toBeGreaterThan(0);
    }
  });

  it("has one spec for each field of each kind, and the big things are loud", () => {
    for (const kind of KINDS) {
      expect(FIELDS[kind].fields.some((f) => f.loud === "loud")).toBe(true);
    }
    expect(new Set([...FIELDS.pay.fields, ...COMMON_FIELDS].map((f) => f.key)).size).toBe(FIELDS.pay.fields.length + COMMON_FIELDS.length);
  });
});

describe("what cannot be shown plainly", () => {
  const cases: [string, unknown][] = [
    ["unknown kind", { ...pay(), kind: "wire" }],
    ["unknown field", { ...pay(), tip: "1" }],
    ["missing field", Object.fromEntries(Object.entries(pay()).filter(([k]) => k !== "memo"))],
    ["wrong type", { ...pay(), amount: 42 }],
    ["not an object", "pay"],
    ["null", null],
    ["array", []],
    ["right-to-left override", pay(1, { payee: "Maple \u202Erewop" })],
    ["isolate", pay(1, { memo: "a\u2066b" })],
    ["zero width space", pay(1, { payee: "Maple\u200bPower" })],
    ["no-break space", pay(1, { payee: "Maple\u00a0Power" })],
    ["byte order mark", pay(1, { memo: "\ufeffhi" })],
    ["variation selector", pay(1, { memo: "a\ufe0f" })],
    ["newline in single-line field", pay(1, { memo: "a\nb" })],
    ["escape character", pay(1, { memo: "\u001b[2J" })],
    ["private use", pay(1, { memo: "\ue000" })],
    ["Cyrillic a inside a Latin word", pay(1, { payee: "M\u0430ple Power" })],
    ["Greek omicron inside a Latin word", pay(1, { payee: "Maple P\u03bfwer" })],
    ["amount with a comma", pay(1, { amount: "1,000" })],
    ["negative amount", pay(1, { amount: "-5" })],
    ["lowercase currency", pay(1, { currency: "usd" })],
    ["time without Z", pay(1, { until: "2026-12-25T10:05:00+00:00" })],
    ["impossible date", pay(1, { until: "2026-02-31T10:05:00Z" })],
    ["until before asked", pay(1, { until: "2026-12-25T09:00:00Z" })],
    ["url host with a lookalike letter", { ...request(), url: "https://api.ex\u0430mple.com/" }],
    ["url with credentials", { ...request(), url: "https://shop.example.com@evil.example/" }],
    ["url with a space", { ...request(), url: "https://example.com/a b" }],
    ["url that is not http", { ...request(), url: "ftp://example.com/" }],
    ["placeholder not listed", { ...request(), secrets: [] }],
    ["secret never used", { ...request(), secrets: ["SHOP_TOKEN", "OTHER"] }],
    ["empty command", { ...run(), argv: [] }],
    ["empty program name", { ...run(), argv: [""] }],
    ["bad commit", { ...run(), commit: "HEAD" }],
    ["version 1", { ...pay(), v: 1 }],
  ];
  it.each(cases)("%s", (_name, a) => {
    expect(problems(a).length).toBeGreaterThan(0);
  });

  it("allows a line break and tab inside a command argument and a body", () => {
    expect(actionProblems({ ...run(), argv: ["sh", "-c", "echo a\n\techo b"] })).toEqual([]);
    expect(actionProblems({ ...request(), body: "a\n\tb" })).toEqual([]);
  });

  it("still flags a bare carriage return in a command", () => {
    expect(problems({ ...run(), argv: ["echo", "a\rb"] }).length).toBeGreaterThan(0);
  });

  it("allows words in one alphabet and plain accented Latin", () => {
    expect(actionProblems(pay(1, { payee: "Café Müller", memo: "Привет мир" }))).toEqual([]);
    expect(textProblems("naïve résumé")).toEqual([]);
  });

  it("never throws for any input and flags what it cannot show", () => {
    fc.assert(fc.property(fc.anything(), (x) => {
      actionProblems(x);
    }), { numRuns: 500 });
    fc.assert(fc.property(fc.string({ unit: "binary" }), (s) => {
      const problemsFound = actionProblems({ ...pay(), memo: s });
      // whatever the memo says, if it passes, it contains only printable text
      if (problemsFound.length === 0) expect(visible(s)).toBe(s);
    }), { numRuns: 1000 });
  });

  it("makes hidden characters visible by code point", () => {
    expect(visible("a\u202eb")).toBe("a[U+202E]b");
    expect(visible("a\nb")).toBe("a[U+000A]b");
    expect(visible("a\nb", true)).toBe("a\nb");
  });
});
