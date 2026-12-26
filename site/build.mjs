// Bundles the functions into functions/ and the page scripts into public/.
// Vercel looks for functions before it builds, so api/ holds a tracked file for each, which points here.
import { build } from "esbuild";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { css, foot, install, recordedSection, vectorsTable, limitsTable, sheets, tabs, top } from "./pages.mjs";
import words from "./shared/verdicts.json" with { type: "json" };
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const at = (...p) => join(root, ...p);

await rm(at("functions"), { recursive: true, force: true });
await rm(at("public"), { recursive: true, force: true });
await mkdir(at("public", "fonts"), { recursive: true });

const entries = async (dir, prefix = "") =>
  (await readdir(at(dir), { withFileTypes: true })).flatMap((e) =>
    e.isDirectory() ? [] : [{ in: at(dir, e.name), out: prefix + e.name.replace(/\.ts$/, "") }],
  );

await build({
  entryPoints: [...(await entries("entries")), ...(await entries(join("entries", "till"), "till/"))],
  outdir: at("functions"),
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  external: ["pg-native"],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: "warning",
});

await build({
  entryPoints: await entries("client"),
  outdir: at("public", "assets"),
  bundle: true,
  minify: true,
  platform: "browser",
  target: ["chrome120", "safari17", "firefox120"],
  format: "iife",
  logLevel: "warning",
});

await cp(at("static"), at("public"), { recursive: true });
await cp(at("..", "packages", "form", "form.css"), at("public", "form.css"));
const recorded = recordedSection(JSON.parse(await readFile(at("static", "recorded.json"), "utf8")), words);
const band = JSON.parse(await readFile(at("..", "capture", "band-recordings.json"), "utf8"));
await cp(at("..", "capture", "band-recordings.json"), at("public", "band-recordings.json"));
const vectors = [];
for (const dir of ["good", "bad"]) {
  for (const f of (await readdir(at("..", "packages", "core", "vectors", dir))).sort()) {
    const file = JSON.parse(await readFile(at("..", "packages", "core", "vectors", dir, f), "utf8"));
    vectors.push({ dir, name: f.replace(".json", ""), description: file.description, expect: file.expect, file });
  }
}
const sample = `/verify#${Buffer.from(JSON.stringify(vectors.find((v) => v.dir === "good").file)).toString("base64url")}`;
for (const name of await readdir(at("static"))) {
  if (!name.endsWith(".src.html")) continue;
  await rm(at("public", name));
  const html = await readFile(at("static", name), "utf8");
  await writeFile(
    at("public", name.replace(".src", "")),
    html.replace("<!--css-->", css).replace("<!--top-->", top).replace("<!--foot-->", foot).replace("<!--sheets-->", sheets()).replace("<!--tabs-->", tabs()).replace("<!--install-->", install).replace("<!--recorded-->", recorded).replace("<!--vectors-->", vectorsTable(vectors)).replace("<!--sample-->", sample).replace("<!--limits-->", limitsTable(band.others.limits)),
  );
}
const fonts = at("..", "packages", "form", "fonts");
await cp(join(fonts, "libre-franklin-latin-wght.woff2"), at("public", "fonts", "franklin.woff2"));
await cp(join(fonts, "courier-prime-400.woff2"), at("public", "fonts", "courier.woff2"));
await cp(join(fonts, "courier-prime-700.woff2"), at("public", "fonts", "courier-bold.woff2"));
for (const name of ["approve", "pair"]) await cp(at("..", "packages", "gate", "approve.html"), at("public", `${name}.html`));
await cp(at("..", "packages", "gate", "approve.sha256"), at("public", "approve.sha256"));
await cp(at("..", "packages", "core", "vectors"), at("public", "vectors"), { recursive: true });
