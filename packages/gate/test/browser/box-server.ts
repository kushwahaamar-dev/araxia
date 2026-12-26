// Runs the in-memory mailbox and approval page for the browser tests. Prints "ready" when listening.
// With "short" as the second argument it answers at once instead of holding a question open, as the hosted site does.
import { startMemoryBox } from "../../src/memory-box.js";

const port = Number(process.argv[2]);
await startMemoryBox(port, { holds: process.argv[3] !== "short" });
console.log("ready");
setInterval(() => undefined, 1 << 30);
