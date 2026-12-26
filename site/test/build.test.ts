import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string): string => readFileSync(join(root, "public", p), "utf8");
const pages = ["index", "verify", "spec", "band"];

beforeAll(() => {
  execFileSync("node", ["build.mjs"], { cwd: root });
});

describe("the built site", () => {
  it.each(pages)("%s has no inline script, inline style or event handler, which the strict policy would block", (p) => {
    const html = read(`${p}.html`);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/);
    expect(html).not.toMatch(/<style/);
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/\son[a-z]+=/);
  });

  it("serves the approval page for /approve and /pair byte for byte as the gate built it", () => {
    const gate = readFileSync(join(root, "..", "packages", "gate", "approve.html"), "utf8");
    expect(read("approve.html")).toBe(gate);
    expect(read("pair.html")).toBe(gate);
  });

  it("keeps every font and script on this origin", () => {
    for (const p of pages) expect(read(`${p}.html`)).not.toMatch(/(src|href)="https?:\/\/(?!github\.com\/kushwahaamar-dev\/araxia)/);
    expect(readdirSync(join(root, "public", "fonts")).length).toBe(3);
  });

  it("lists every vector with its expected result", () => {
    const spec = read("spec.html");
    const files = [...readdirSync(join(root, "..", "packages", "core", "vectors", "bad")), ...readdirSync(join(root, "..", "packages", "core", "vectors", "good"))];
    for (const f of files) expect(spec).toContain(f.replace(".json", ""));
    expect(spec).toContain("Rejected on time");
  });

  it("puts a recorded run in the home page for visitors without scripts", () => {
    const home = read("index.html");
    expect(home).toContain("A recorded run");
    expect(home).toContain("This is not the order the till made.");
  });

  it("prints the install command, and every page has the icon and the link picture", () => {
    expect(read("index.html")).toContain("npx -y https://github.com/kushwahaamar-dev/araxia/releases/latest/download/araxia.tgz setup");
    for (const p of [...pages, "404"]) {
      const html = read(`${p}.html`);
      expect(html).not.toMatch(/<!--[a-z]+-->/);
      expect(html).toContain('rel="icon" href="/icon.svg"');
      expect(html).toMatch(/og:image" content="https:\/\/[^"]+\/card\.png"/);
    }
  });

  it("has a tracked file for every function, because Vercel looks for them before it builds", () => {
    const names = ["box", "till/start", "till/pin", "till/order", "till/pay"];
    for (const n of names) {
      const verbs = [...readFileSync(join(root, "entries", `${n}.ts`), "utf8").matchAll(/export async function (\w+)/g)].map((m) => m[1]);
      expect(readFileSync(join(root, "api", `${n}.mjs`), "utf8")).toBe(`export { ${verbs.join(", ")} } from "${"../".repeat(n.split("/").length)}functions/${n}.mjs";\n`);
    }
  });

  it("uses no gradients and no capital-letter labels", () => {
    for (const css of ["press.css", "site.css"]) {
      expect(read(css)).not.toMatch(/gradient/);
      expect(read(css)).not.toMatch(/text-transform:\s*uppercase/);
    }
  });
});
