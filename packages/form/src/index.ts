import { readFileSync } from "node:fs";

const here = (p: string): URL => new URL(p, import.meta.url);

const FACES = [
  { family: "Libre Franklin", file: "libre-franklin-latin-wght.woff2", weight: "100 900" },
  { family: "Courier Prime", file: "courier-prime-400.woff2", weight: "400" },
  { family: "Courier Prime", file: "courier-prime-700.woff2", weight: "700" },
] as const;

/** The sheet styles alone. Fonts are not included. */
export function formStyles(): string {
  return readFileSync(here("../form.css"), "utf8");
}

/** @font-face rules with the font files inlined as data: URLs, so a page can be one file. */
export function fontFaces(): string {
  return FACES.map((f) => {
    const data = readFileSync(here(`../fonts/${f.file}`)).toString("base64");
    return `@font-face{font-family:"${f.family}";font-weight:${f.weight};font-display:swap;src:url(data:font/woff2;base64,${data}) format("woff2")}`;
  }).join("\n");
}

/** Styles plus inlined fonts. */
export function formCss(): string {
  return `${fontFaces()}\n${formStyles()}`;
}
