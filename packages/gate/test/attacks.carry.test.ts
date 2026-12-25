import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { carryRun } from "../src/carry.js";
import { approvedTicket, repo, rig } from "./helpers.js";

// Attacks on carrying out an approval. Every test here passed on the first try: the attack failed.
describe("an approval used for something else", () => {
  it("a ticket whose argument list was edited after the approval", async () => {
    const r = await rig();
    const cwd = repo({ "a.txt": "x\n" });
    const t = await approvedTicket(r, ["/bin/echo", "approved"], cwd);
    t.action.argv = ["/bin/echo", "not approved"];
    t.plan.fields.argv = t.action.argv;
    const out = await carryRun(t, r.cfg, r.home);
    expect(out.ran).toBe(false);
    expect(out.sentence).toMatch(/does not hold/);
  });

  it("a ticket moved to another folder", async () => {
    const r = await rig();
    const cwd = repo({ "a.txt": "x\n" });
    const t = await approvedTicket(r, ["/bin/echo", "hi"], cwd);
    const prior = process.cwd();
    process.chdir(repo({ "b.txt": "y\n" }));
    try {
      expect((await carryRun(t, r.cfg, r.home)).ran).toBe(false);
    } finally {
      process.chdir(prior);
    }
  });

  it("a ticket for another machine", async () => {
    const r = await rig();
    const cwd = repo({ "a.txt": "x\n" });
    const t = await approvedTicket(r, ["/bin/echo", "hi"], cwd, { for: "someone-elses-machine" });
    process.chdir(cwd);
    expect((await carryRun(t, r.cfg, r.home)).sentence).toMatch(/different machine/);
  });

  it("a ticket whose key is not pinned here", async () => {
    const r = await rig();
    const other = await rig();
    const cwd = repo({ "a.txt": "x\n" });
    const t = await approvedTicket(other, ["/bin/echo", "hi"], cwd);
    process.chdir(cwd);
    expect((await carryRun(t, r.cfg, r.home)).ran).toBe(false);
  });

  it("eight processes carrying the same ticket at once", async () => {
    const r = await rig();
    const cwd = repo({ "a.txt": "x\n" });
    const t = await approvedTicket(r, ["/usr/bin/true"], cwd);
    process.chdir(cwd);
    const results = await Promise.all(Array.from({ length: 8 }, () => carryRun(structuredClone(t), r.cfg, r.home)));
    expect(results.filter((o) => o.ran)).toHaveLength(1);
  });

  it("a script edited after the approval", async () => {
    const r = await rig();
    const cwd = repo({ "run.sh": "echo one\n", "a.txt": "x\n" });
    writeFileSync(join(cwd, "a.txt"), "changed before asking\n");
    const t = await approvedTicket(r, ["/bin/sh", "run.sh"], cwd);
    writeFileSync(join(cwd, "run.sh"), "echo two\n");
    process.chdir(cwd);
    const out = await carryRun(t, r.cfg, r.home);
    expect(out.ran).toBe(false);
    expect(out.sentence).toMatch(/changed|script/);
  });
});
