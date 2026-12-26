interface Rec {
  id: string;
  t: number[];
  bpm: number[];
  flat_s: number[];
  state: string[];
  events: { t: number; text: string }[];
}
interface Data {
  recordings: Rec[];
  others: { limits: [number, number, number, number][]; wearers: number; hours: number };
}

const NAMES: Record<string, string> = { worn: "Worn the whole time", "taken-off": "Taken off", "put-back-on": "Put back on" };
const EVENT_NAMES: Record<string, string[]> = {
  worn: ["On the wrist"],
  "taken-off": ["On the wrist", "Last change"],
  "put-back-on": ["Put back on", "Live again"],
};
const NS = "http://www.w3.org/2000/svg";

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the element type it expects
const $ = <T extends Element>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`missing #${id}`);
  return e as unknown as T;
};

function el(tag: string, attrs: Record<string, string | number> = {}, text?: string): SVGElement {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  return e;
}

const state = { rec: 0, limit: 15, at: 0, timer: 0 };
let data: Data;

const stateAt = (r: Rec, i: number, limit: number): string => (r.state[i] === "WARMING" ? "WARMING" : r.flat_s[i]! >= limit ? "FLAT" : "READY");
const f1 = (n: number): string => n.toFixed(1);

function runs(r: Rec, limit: number): { from: number; to: number; state: string }[] {
  const out: { from: number; to: number; state: string }[] = [];
  for (let i = 0; i < r.t.length; i++) {
    const s = stateAt(r, i, limit);
    const end = r.t[i + 1] ?? r.t[i]! + 1;
    const last = out[out.length - 1];
    if (last && last.state === s) last.to = end;
    else out.push({ from: r.t[i]!, to: end, state: s });
  }
  return out;
}

let W = 640;
const L = 44;
const R = 12;

/** Draws in real pixels, so the text stays the size it is written at on a phone. */
function sizeTo(svg: SVGSVGElement, height: number): void {
  W = Math.max(300, Math.round(svg.getBoundingClientRect().width || 640));
  svg.setAttribute("viewBox", `0 0 ${W} ${height}`);
  svg.setAttribute("height", String(height));
}

function drawRecording(): void {
  const r = data.recordings[state.rec]!;
  const svg = $<SVGSVGElement>("svg1");
  sizeTo(svg, 260);
  svg.replaceChildren();
  const tMax = r.t[r.t.length - 1]! + 1;
  const x = (t: number): number => L + (t / tMax) * (W - L - R);
  const lo = Math.floor((Math.min(...r.bpm) - 3) / 5) * 5;
  const hi = Math.ceil((Math.max(...r.bpm) + 3) / 5) * 5;
  const top = 44;
  const bottom = 148;
  const sy = 184;
  const y = (b: number): number => bottom - ((b - lo) / (hi - lo)) * (bottom - top);

  for (let b = lo; b <= hi; b += 5) {
    svg.append(el("line", { class: "grid", x1: L, x2: W - R, y1: y(b), y2: y(b) }), el("text", { class: "muted", x: L - 6, y: y(b) + 4, "text-anchor": "end" }, String(b)));
  }
  svg.append(el("text", { class: "muted", x: 4, y: 16 }, "Heart rate the band sends (beats per minute)"));

  for (const run of runs(r, state.limit)) {
    if (run.state === "FLAT" && r.id === "worn") svg.append(el("rect", { class: "false-flat", x: x(run.from), y: top - 6, width: Math.max(2, x(run.to) - x(run.from)), height: bottom - top + 12 }));
  }
  svg.append(el("path", { class: "pulse", d: r.t.map((t, i) => `${i ? "L" : "M"}${f1(x(t))} ${f1(y(r.bpm[i]!))}`).join("") }));

  r.events.forEach((ev, i) => {
    const name = EVENT_NAMES[r.id]?.[i] ?? "Event";
    if (i > 0 || r.id === "put-back-on") {
      const near = x(ev.t) > W - 110;
      svg.append(el("line", { class: "mark-line", x1: x(ev.t), x2: x(ev.t), y1: top - 8, y2: sy + 30 }), el("text", { class: "muted", x: x(ev.t) + (near ? -4 : 4), y: top - 10, "text-anchor": near ? "end" : "start" }, name));
    }
  });

  for (const run of runs(r, state.limit)) {
    const w = x(run.to) - x(run.from);
    svg.append(el("rect", { class: run.state.toLowerCase(), x: x(run.from), y: sy, width: Math.max(1, w - 1), height: 24 }));
    if (w > 46) svg.append(el("text", { class: "strip-label", x: x(run.from) + 6, y: sy + 16 }, run.state));
  }
  for (let t = 0; t <= tMax; t += tMax > 150 ? 30 : 15) {
    svg.append(el("text", { class: "muted", x: x(t), y: 236, "text-anchor": "middle" }, `${t} s`));
  }

  const i = state.at;
  svg.append(el("line", { class: "cursor", x1: x(r.t[i]!), x2: x(r.t[i]!), y1: top - 6, y2: sy + 30 }), el("circle", { class: "dot", cx: x(r.t[i]!), cy: y(r.bpm[i]!), r: 5 }));
  // drawn after the cursor line so the line does not run through it
  svg.append(el("text", { class: "muted", x: W - R, y: sy - 6, "text-anchor": "end" }, "What the detector says"));
  $("cap1").textContent = summaryText(r);
  svg.setAttribute("aria-label", summaryText(r));
  readout(r);
}

function summaryText(r: Rec): string {
  const limit = state.limit;
  const rs = runs(r, limit);
  if (r.id === "worn") {
    const flat = rs.filter((x) => x.state === "FLAT");
    const secs = flat.reduce((n, x) => n + x.to - x.from, 0);
    const total = r.t[r.t.length - 1]!;
    return flat.length === 0
      ? `At a ${limit} second limit the detector never says FLAT while this band is on the wrist (${Math.round(total)} seconds).`
      : `At a ${limit} second limit the detector says FLAT ${flat.length === 1 ? "once" : `${flat.length} times`} while the band is on the wrist, ${f1(secs)} of ${Math.round(total)} seconds. Each of those is a wrong refusal, shaded on the chart.`;
  }
  const firstFlat = rs.find((x) => x.state === "FLAT");
  if (r.id === "taken-off") {
    const last = r.events[1]!.t;
    return firstFlat
      ? `The number last changed at ${f1(last)} s and the band came off at or after that. At a ${limit} second limit the detector says FLAT at ${f1(firstFlat.from)} s, ${f1(firstFlat.from - last)} s later. Until then a band lying on a desk reads READY. After that it repeats the same number for ${f1(r.t[r.t.length - 1]! - last)} s, to the end of the recording.`
      : `At a ${limit} second limit the detector never says FLAT in this recording.`;
  }
  const live = r.events[1]!.t;
  return `The recording starts after the band was put back on, still repeating the old number. At a ${limit} second limit the detector ${firstFlat ? `says FLAT from ${f1(firstFlat.from)} s until live readings return at ${f1(live)} s` : "never says FLAT"}. Even a worn band repeated one value for 15.1 s here, so a 15 second limit sits right on the edge.`;
}

function readout(r: Rec): void {
  const i = state.at;
  const s = stateAt(r, i, state.limit);
  $("readout").textContent = `At ${f1(r.t[i]!)} s the band sends ${r.bpm[i]} beats per minute, unchanged for ${f1(r.flat_s[i]!)} s. The detector says ${s}.`;
  $("summary1").textContent = summaryText(r);
  $("limit-out").textContent = String(state.limit);
}

function drawTrade(): void {
  const svg = $<SVGSVGElement>("svg2");
  sizeTo(svg, 300);
  svg.replaceChildren();
  const limits = data.others.limits;
  const xMax = 40;
  const yLo = Math.log10(0.04);
  const yHi = Math.log10(40);
  const left = 54;
  const x = (w: number): number => left + (w / xMax) * (W - left - R);
  const y = (pct: number): number => 240 - ((Math.log10(pct) - yLo) / (yHi - yLo)) * 205;
  for (const p of [0.1, 1, 10]) svg.append(el("line", { class: "grid", x1: left, x2: W - R, y1: y(p), y2: y(p) }), el("text", { class: "muted", x: left - 6, y: y(p) + 4, "text-anchor": "end" }, `${p}%`));
  for (let w = 0; w <= xMax; w += 10) svg.append(el("text", { class: "muted", x: x(w), y: 262, "text-anchor": "middle" }, `${w} s`));
  svg.append(
    el("text", { class: "muted", x: 4, y: 16 }, "Share of worn time refused (log scale)"),
    el("text", { class: "muted", x: W - R, y: 290, "text-anchor": "end" }, "Mean wait after removal (seconds)"),
    el("path", { class: "trade", d: limits.map(([, share, , wait], i) => `${i ? "L" : "M"}${f1(x(wait))} ${f1(y(share * 100))}`).join("") }),
  );
  for (const [limit, share, , wait] of limits) {
    const c = el("circle", { class: `pt${limit === state.limit ? " on" : ""}`, cx: x(wait), cy: y(share * 100), r: limit === state.limit ? 7 : 4.5 });
    c.addEventListener("click", () => setLimit(limit));
    svg.append(c);
    if ([6, 10, 15, 20, 30].includes(limit)) svg.append(el("text", { x: x(wait) + 9, y: y(share * 100) - 7 }, `${limit} s`));
  }
  const row = limits.find((l) => l[0] === state.limit);
  if (row) {
    $("readout2").textContent = `Limit ${row[0]} s: refuses ${(row[1] * 100).toFixed(2)}% of worn time, raises ${row[2].toFixed(1)} false alarms per hour of wear, and a removed band reads READY for ${row[3].toFixed(1)} s on average (${data.others.wearers} wearers, ${data.others.hours} hours).`;
  }
}

function setLimit(n: number): void {
  state.limit = Math.min(30, Math.max(6, n));
  $<HTMLInputElement>("limit").value = String(state.limit);
  redraw();
}

function redraw(): void {
  drawRecording();
  drawTrade();
}

function setAt(i: number): void {
  const r = data.recordings[state.rec]!;
  state.at = Math.max(0, Math.min(r.t.length - 1, i));
  $<HTMLInputElement>("time").value = String(state.at);
  drawRecording();
}

function stop(): void {
  clearInterval(state.timer);
  state.timer = 0;
  $("play").textContent = "Play";
}

function pick(i: number): void {
  stop();
  state.rec = i;
  state.at = 0;
  const r = data.recordings[i]!;
  $<HTMLInputElement>("time").max = String(r.t.length - 1);
  $<HTMLInputElement>("time").value = "0";
  for (const [k, b] of [...$("which").children].entries()) b.setAttribute("aria-checked", String(k === i));
  redraw();
}

async function init(): Promise<void> {
  data = (await (await fetch("/band-recordings.json")).json()) as Data;
  const which = $("which");
  data.recordings.forEach((r, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "radio");
    b.textContent = NAMES[r.id] ?? r.id;
    b.addEventListener("click", () => pick(i));
    which.append(b);
  });
  $<HTMLInputElement>("limit").addEventListener("input", (e) => setLimit(Number((e.target as HTMLInputElement).value)));
  $<HTMLInputElement>("time").addEventListener("input", (e) => {
    stop();
    setAt(Number((e.target as HTMLInputElement).value));
  });
  $("play").addEventListener("click", () => {
    if (state.timer) return stop();
    const r = data.recordings[state.rec]!;
    if (state.at >= r.t.length - 1) state.at = 0;
    $("play").textContent = "Pause";
    state.timer = window.setInterval(() => {
      if (state.at >= r.t.length - 1) return stop();
      setAt(state.at + 1);
    }, 60);
  });
  const svg = $<SVGSVGElement>("svg1");
  const fromPointer = (e: PointerEvent): void => {
    const box = svg.getBoundingClientRect();
    const r = data.recordings[state.rec]!;
    const tMax = r.t[r.t.length - 1]! + 1;
    const t = (((e.clientX - box.left) / box.width) * W - L) / (W - L - R) * tMax;
    let best = 0;
    r.t.forEach((v, i) => {
      if (Math.abs(v - t) < Math.abs(r.t[best]! - t)) best = i;
    });
    stop();
    setAt(best);
  };
  svg.addEventListener("pointerdown", (e) => {
    svg.setPointerCapture(e.pointerId);
    fromPointer(e);
  });
  svg.addEventListener("pointermove", (e) => {
    if (e.buttons || e.pointerType === "mouse") fromPointer(e);
  });
  new ResizeObserver(() => {
    const w = Math.round($("svg1").getBoundingClientRect().width);
    if (w !== W) redraw();
  }).observe($("chart1"));
  pick(1);
}

void init();
