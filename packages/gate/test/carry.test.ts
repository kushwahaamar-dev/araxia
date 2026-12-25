import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { newKey } from "../../core/test/authenticator.js";
import { carryRun } from "./../src/carry.js";
import { readLog, saveConfig, unfinishedClaims } from "../src/state.js";
import { approvedTicket, repo, rig } from "./helpers.js";

const cwd0 = process.cwd();
afterEach(() => process.chdir(cwd0));

async function setup(files: Record<string, string> = { "a.txt": "one" }) {
  const r = await rig();
  const dir = repo(files);
  process.chdir(dir);
  const marker = join(dir, "..", `marker-${Math.random().toString(36).slice(2)}`);
  const ticket = await approvedTicket(r, ["touch", marker], dir);
  return { r, dir, marker, ticket };
}

describe("carrying out an approval", () => {
  it("runs the approved argument list once, and the second try is refused", async () => {
    const { r, marker, ticket } = await setup();
    const first = await carryRun(ticket, r.cfg, r.home);
    expect(first).toMatchObject({ ran: true, code: 0 });
    expect(existsSync(marker)).toBe(true);
    const second = await carryRun(ticket, r.cfg, r.home);
    expect(second.ran).toBe(false);
    expect(second.sentence).toMatch(/already used/);
    expect(readLog(r.home).map((e) => e.event)).toEqual(["ran", "finished", "blocked"]);
    expect(unfinishedClaims(r.home)).toEqual([]);
  });

  it("keeps a receipt that verifies later", async () => {
    const { r, ticket } = await setup();
    await carryRun(ticket, r.cfg, r.home);
    expect(readFileSync(join(r.home, "receipts", `${ticket.action.nonce}.receipt`), "utf8").trim()).toBe(ticket.receipt);
  });

  it("does not run a different command under the same receipt", async () => {
    const { r, marker, ticket } = await setup();
    const forged = { ...ticket, action: { ...ticket.action, argv: ["/bin/rm", "-rf", "/"] } };
    const out = await carryRun(forged, r.cfg, r.home);
    expect(out.ran).toBe(false);
    expect(out.sentence).toMatch(/does not hold/);
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses a receipt signed by a key that was never pinned", async () => {
    const { r, ticket } = await setup();
    const other = { ...r, signer: await newKey("ES256") };
    const stranger = await approvedTicket(other, ["touch", join(r.home, "x")], process.cwd());
    expect((await carryRun(stranger, r.cfg, r.home)).sentence).toMatch(/not one this machine has pinned/);
    void ticket;
  });

  it("refuses an approval that has expired or is for another machine", async () => {
    const { r, dir } = await setup();
    const old = await approvedTicket(r, ["touch", join(dir, "x")], dir, { asked: "2020-01-01T00:00:00Z", until: "2020-01-01T00:05:00Z" });
    expect((await carryRun(old, r.cfg, r.home)).sentence).toMatch(/expired/);
    const other = await approvedTicket(r, ["touch", join(dir, "x")], dir, { for: "some_other_machine" });
    expect((await carryRun(other, r.cfg, r.home)).sentence).toMatch(/different machine/);
  });

  it("refuses when started in another folder", async () => {
    const { r, ticket } = await setup();
    process.chdir(join(r.home, "bin").replace(/bin$/, ""));
    expect((await carryRun(ticket, r.cfg, r.home)).sentence).toMatch(/started somewhere else/);
  });

  it("spends the approval when something changed after it, and does not run", async () => {
    const { r, dir, marker } = await setup();
    writeFileSync(join(dir, "a.txt"), "edited before approval");
    const ticket = await approvedTicket(r, ["touch", marker], dir);
    writeFileSync(join(dir, "a.txt"), "edited after approval");
    const out = await carryRun(ticket, r.cfg, r.home);
    expect(out).toMatchObject({ ran: false });
    expect(out.sentence).toMatch(/a\.txt was edited.*approval is spent/);
    expect(existsSync(marker)).toBe(false);
    expect((await carryRun(ticket, r.cfg, r.home)).sentence).toMatch(/already used/);
  });

  it("passes the exit code through", async () => {
    const { r, dir } = await setup();
    const ticket = await approvedTicket(r, ["sh", "-c", "exit 7"], dir);
    expect(await carryRun(ticket, r.cfg, r.home)).toMatchObject({ ran: true, code: 7 });
  });
});

function bridgeAnswering(home: string, state: string, source = "live"): Promise<() => Promise<void>> {
  const path = join(home, "band.sock");
  const server = createServer((c) => {
    c.once("data", () => c.end(JSON.stringify({ v: 1, source, state, flat_ms: 0, age_ms: 100 }) + "\n"));
  });
  return new Promise((done) => {
    server.listen(path, () => {
      chmodSync(path, 0o600);
      done(() => new Promise<void>((closed) => server.close(() => { closed(); })));
    });
  });
}

describe("presence", () => {
  it("only stops things: no bridge, a flat band or a recording refuse and claim nothing; a worn band lets it run", async () => {
    const { r, dir, marker } = await setup();
    r.cfg.presence = "required";
    saveConfig(r.cfg, r.home);
    const ticket = await approvedTicket(r, ["touch", marker], dir);
    expect((await carryRun(ticket, r.cfg, r.home)).sentence).toMatch(/no band bridge is running/);
    let stop = await bridgeAnswering(r.home, "FLAT");
    expect((await carryRun(ticket, r.cfg, r.home)).sentence).toMatch(/does not look worn/);
    await stop();
    stop = await bridgeAnswering(r.home, "READY", "recorded");
    expect((await carryRun(ticket, r.cfg, r.home)).sentence).toMatch(/recording/);
    await stop();
    expect(unfinishedClaims(r.home)).toEqual([]);
    stop = await bridgeAnswering(r.home, "READY");
    expect((await carryRun(ticket, r.cfg, r.home)).ran).toBe(true);
    await stop();
  });
  it("is not consulted when off", async () => {
    const { r, ticket } = await setup();
    expect((await carryRun(ticket, r.cfg, r.home)).ran).toBe(true);
  });
});
