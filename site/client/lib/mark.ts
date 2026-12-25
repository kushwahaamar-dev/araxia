import { sha256, type Bytes } from "@araxia/core";

export interface Mark {
  /** One or two strokes in a 300 by 100 box. */
  strokes: string[];
  /** Four hex digits, a space, four more. */
  id: string;
}

const f = (n: number): string => n.toFixed(1);

/** Smooth curve through the points (Catmull-Rom turned into cubic Beziers). */
function through(pts: [number, number][]): string {
  let d = `M${f(pts[0]![0])} ${f(pts[0]![1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)} ${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)} ${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])} ${f(p2[1])}`;
  }
  return d;
}

/**
 * The mark a touch leaves. Every byte comes from SHA-256 of the signature, so the same
 * signature draws the same mark on every sheet and a different signature draws a different one.
 */
export async function markFrom(signature: Bytes): Promise<Mark> {
  const h = await sha256(signature);
  const unit = (i: number): number => h[i]! / 255;
  const n = 9;
  const pts: [number, number][] = [];
  // a looping start, like the first letter of a name
  const x0 = 18 + unit(0) * 18;
  pts.push([x0, 62 + unit(1) * 12], [x0 + 22, 18 + unit(2) * 14], [x0 + 6, 20 + unit(3) * 12], [x0 + 20, 70 + unit(4) * 10]);
  for (let i = 0; i < n; i++) {
    const x = x0 + 40 + (i * (300 - x0 - 70)) / (n - 1) + (unit(5 + i) - 0.5) * 14;
    const y = 50 + (unit(14 + i) - 0.5) * 56;
    pts.push([x, y]);
  }
  const last = pts[pts.length - 1]!;
  pts.push([Math.min(284, last[0] + 18), 62 + unit(23) * 20]);
  const underline = through([
    [x0 - 4, 84 + unit(24) * 6],
    [150, 78 + unit(25) * 8],
    [Math.min(290, last[0] + 24), 74 + unit(26) * 8],
  ]);
  return { strokes: [through(pts), underline], id: `${hex(h[28]!)}${hex(h[29]!)} ${hex(h[30]!)}${hex(h[31]!)}` };
}

const hex = (b: number): string => b.toString(16).padStart(2, "0");
