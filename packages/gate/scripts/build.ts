// Builds the one-file approval page (approve.html, committed) and the command line bundle (dist/araxia.mjs).
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { formCss } from "@araxia/form";

const root = fileURLToPath(new URL("..", import.meta.url));
const at = (p: string): string => root + p;
const sha256b64 = (s: string): string => createHash("sha256").update(s).digest("base64");

const page = await build({
  entryPoints: [at("page/main.ts")],
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2022",
  platform: "browser",
  write: false,
  legalComments: "none",
});
const js = page.outputFiles[0]!.text.trim();
if (js.includes("</script")) throw new Error("the bundled script contains a closing script tag");
const css = `${formCss()}\n${readFileSync(at("page/page.css"), "utf8")}`;

const csp = [
  "default-src 'none'",
  `script-src 'sha256-${sha256b64(js)}'`,
  `style-src 'sha256-${sha256b64(css)}'`,
  "font-src data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const html = readFileSync(at("page/template.html"), "utf8")
  .replace("__CSP__", () => csp)
  .replace("__CSS__", () => css)
  .replace("__JS__", () => js);
writeFileSync(at("approve.html"), html);
writeFileSync(at("approve.sha256"), `${createHash("sha256").update(html).digest("hex")}\n`);

await build({
  entryPoints: [at("src/cli.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  outfile: at("dist/araxia.mjs"),
  banner: { js: "#!/usr/bin/env node" },
  legalComments: "none",
  logLevel: "warning",
});
// The copy the tests drive. It honours ARAXIA_ALLOW_NO_TTY and ARAXIA_ALLOW_RECORDED_PRESENCE; the shipped one does not.
await build({
  entryPoints: [at("src/cli.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  outfile: at("dist/araxia-test.mjs"),
  define: { __ARAXIA_TEST_BUILD__: "true" },
  logLevel: "warning",
});
mkdirSync(at("dist"), { recursive: true });
copyFileSync(at("approve.html"), at("dist/approve.html"));
console.log(`approve.html ${html.length} bytes, sha256 ${readFileSync(at("approve.sha256"), "utf8").trim()}`);
