// Bundles the functions into api/ (what Vercel runs) and the page scripts into public/.
import { build } from "esbuild";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const at = (...p) => join(root, ...p);

await rm(at("api"), { recursive: true, force: true });
await rm(at("public"), { recursive: true, force: true });
await mkdir(at("public", "fonts"), { recursive: true });

const entries = async (dir, prefix = "") =>
  (await readdir(at(dir), { withFileTypes: true })).flatMap((e) =>
    e.isDirectory() ? [] : [{ in: at(dir, e.name), out: prefix + e.name.replace(/\.ts$/, "") }],
  );

await build({
  entryPoints: [...(await entries("entries")), ...(await entries(join("entries", "till"), "till/"))],
  outdir: at("api"),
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
const franklin = at("..", "node_modules", "@fontsource-variable", "libre-franklin", "files");
const courier = at("..", "node_modules", "@fontsource", "courier-prime", "files");
await cp(join(franklin, "libre-franklin-latin-wght-normal.woff2"), at("public", "fonts", "franklin.woff2"));
await cp(join(franklin, "libre-franklin-latin-wght-italic.woff2"), at("public", "fonts", "franklin-italic.woff2"));
await cp(join(courier, "courier-prime-latin-400-normal.woff2"), at("public", "fonts", "courier.woff2"));
await cp(join(courier, "courier-prime-latin-700-normal.woff2"), at("public", "fonts", "courier-bold.woff2"));
await cp(at("..", "packages", "core", "vectors"), at("public", "vectors"), { recursive: true });
