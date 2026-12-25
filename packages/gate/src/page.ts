import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

let cached: Buffer | null = null;

/** The approval page's bytes. Next to the bundle when installed, one folder up when run from source. */
export function pageBytes(): Buffer {
  if (cached) return cached;
  for (const rel of ["./approve.html", "../approve.html"]) {
    try {
      cached = readFileSync(new URL(rel, import.meta.url));
      return cached;
    } catch {
      /* try the next place */
    }
  }
  throw new Error("approve.html is missing from the araxia install");
}

export const pageHash = (): string => createHash("sha256").update(pageBytes()).digest("hex");
