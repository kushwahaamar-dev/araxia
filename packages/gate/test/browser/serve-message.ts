// Serves one hand-made message on the localhost page, so a browser test can see what the page does with it.
// Usage: serve-message.ts <port> <path to JSON message>. Prints the link, then the page's reply.
import { readFileSync } from "node:fs";
import { startLocal } from "../../src/local.js";

const [port, file] = process.argv.slice(2);
const token = "t".repeat(32);
const session = await startLocal({ port: Number(port), token, message: JSON.parse(readFileSync(file!, "utf8")), timeoutMs: 60_000 });
console.log(`link http://localhost:${port}/approve#local.${token}`);
console.log(`reply ${JSON.stringify(await session.reply)}`);
session.close();
