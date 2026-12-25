import { describe, expect, it } from "vitest";
import { actionProblems } from "../src/index.js";
import { pay, run } from "./fixtures.js";

// Round 2. A failing test means a person is shown something that is not what is signed.
describe("text that looks like another text", () => {
  it("control: a Cyrillic letter inside a Latin word is flagged", () => {
    expect(actionProblems(pay(1, { payee: "M\u0430ple Power" })).length).toBeGreaterThan(0);
  });

  it.each([
    ["a Braille blank, which draws as empty space", "Maple Power\u2800"],
    ["a Latin small alpha for a", "M\u0251ple Power"],
    ["a Latin script g for g", "Maple Power Co\u0261"],
    ["a dotless i for i", "Maple Power Cl\u0131ent"],
  ])("%s in a payee", (_why, payee) => {
    expect(actionProblems(pay(1, { payee })).length, JSON.stringify(payee)).toBeGreaterThan(0);
  });

  it("a Braille blank as a whole argument, which shows as an empty line", () => {
    expect(actionProblems({ ...run(), argv: ["git", "push", "\u2800", "--force"] }).length).toBeGreaterThan(0);
  });
});
