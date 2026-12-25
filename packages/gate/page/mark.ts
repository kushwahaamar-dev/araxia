const SVG = "http://www.w3.org/2000/svg";

/** A fingerprint-like mark drawn from the signature bytes, so the same signature always leaves the same mark. */
export function touchMark(signature: Uint8Array): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 120 120");
  svg.setAttribute("class", "mark");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "A mark drawn from your signature");
  const at = (i: number): number => signature[i % signature.length]! / 255;
  for (let k = 0; k < 12; k++) {
    const r = 8 + k * 4.4;
    const start = at(k * 3) * Math.PI * 2;
    const sweep = 1.3 + at(k * 3 + 1) * 3.5;
    const cx = 60 + (at(k * 3 + 2) - 0.5) * 6;
    const cy = 60 + (at(k * 3 + 3) - 0.5) * 6;
    const x0 = cx + r * Math.cos(start);
    const y0 = cy + r * Math.sin(start);
    const x1 = cx + r * Math.cos(start + sweep);
    const y1 = cy + r * Math.sin(start + sweep);
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r.toFixed(2)} ${r.toFixed(2)} 0 ${sweep > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.7");
    path.setAttribute("stroke-linecap", "round");
    svg.append(path);
  }
  return svg;
}
