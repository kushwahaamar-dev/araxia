// Prints the size of the browser bundle the one-file approval page would carry.
import { build } from "esbuild";
import { gzipSync } from "node:zlib";

const entries = {
  "everything exported": "export * from './src/index.ts';",
  "approval page (describe, challenge, request options, mailbox, receipt)":
    "export { actionProblems, describe, challengeFor, requestOptions, creationOptions, readRegistration, openMailbox, seal, open, encodeReceipt } from './src/index.ts';",
  "verify page (decode, verify, describe)": "export { verify, describe, actionProblems } from './src/index.ts';",
};

for (const [name, contents] of Object.entries(entries)) {
  const out = await build({
    stdin: { contents, resolveDir: new URL("..", import.meta.url).pathname, loader: "ts" },
    bundle: true,
    minify: true,
    format: "iife",
    globalName: "araxia",
    platform: "browser",
    target: "es2022",
    write: false,
  });
  const code = out.outputFiles[0].contents;
  console.log(`${name}: ${code.length} bytes minified, ${gzipSync(code).length} bytes gzipped`);
}
