import { describe, expect, it } from "vitest";
import type { RunAction } from "@araxia/core";
import { renderAction } from "../src/terminal.js";

// Round 2. The prompt the gate prints in the terminal is part of what the person reads.
const action = (argv: string[]): RunAction => ({
  v: 2,
  for: "gate_local_1",
  nonce: "A".repeat(43),
  asked: "2026-12-25T10:00:00Z",
  until: "2026-12-25T10:05:00Z",
  kind: "run",
  argv,
  cwd: "/home/dev/shop",
  commit: "none",
  dirty: [],
  script: "none",
  scriptSha256: "none",
});

describe("two different argument lists drawn the same in the terminal", () => {
  it("one argument with a line break and two arguments are told apart", () => {
    const one = renderAction(action(["/bin/sh", "-c", "echo hi\nrm -rf ~"]));
    const two = renderAction(action(["/bin/sh", "-c", "echo hi", "rm -rf ~"]));
    expect(one).not.toEqual(two);
  });
});
