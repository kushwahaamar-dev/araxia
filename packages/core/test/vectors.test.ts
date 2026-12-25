import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHECK_IDS, verify, type Action, type CheckId, type PinnedKey } from "../src/index.js";

interface Vector {
  name: string;
  expect: { ok: boolean; fails: CheckId[] };
  receipt: string;
  input: { expected: Action | null; keys: PinnedKey[]; rpIds: string[]; origins: string[]; now: string };
}

const dir = new URL("../vectors/", import.meta.url);
const load = (sub: string): Vector[] =>
  readdirSync(new URL(`${sub}/`, dir))
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(new URL(`${sub}/${f}`, dir), "utf8")) as Vector);

const run = (v: Vector) => verify(v.receipt, { ...v.input, now: Date.parse(v.input.now) });

describe("good vectors", () => {
  it.each(load("good").map((v) => [v.name, v] as const))("%s verifies", async (_n, v) => {
    const verdict = await run(v);
    expect(verdict.checks.filter((c) => c.status === "fail")).toEqual([]);
    expect(verdict.ok).toBe(true);
  });
});

describe("bad vectors", () => {
  const bad = load("bad");
  it("covers the failure cases listed in the brief", () => {
    expect(bad.length).toBeGreaterThanOrEqual(30);
  });

  it.each(bad.map((v) => [v.name, v] as const))("%s fails exactly the check it names", async (_n, v) => {
    const verdict = await run(v);
    const failed = verdict.checks.filter((c) => c.status === "fail").map((c) => c.id);
    expect(failed).toEqual(v.expect.fails);
    expect(failed).toHaveLength(1);
    expect(verdict.ok).toBe(false);
  });

  it("reports every check, in a fixed order, each with a sentence", async () => {
    const verdict = await run(bad[0]!);
    expect(verdict.checks.map((c) => c.id)).toEqual([...CHECK_IDS]);
    for (const c of verdict.checks) expect(c.sentence.length).toBeGreaterThan(10);
  });
});
