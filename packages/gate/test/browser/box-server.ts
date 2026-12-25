// Runs the in-memory mailbox and approval page for the browser tests. Prints "ready" when listening.
import { startMemoryBox } from "../../src/memory-box.js";

const port = Number(process.argv[2]);
await startMemoryBox(port);
console.log("ready");
setInterval(() => undefined, 1 << 30);
