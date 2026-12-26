import {
  challengeFor,
  creationOptions,
  describe,
  encodeReceipt,
  fromB64u,
  parseTime,
  readRegistration,
  requestOptions,
  toB64u,
  type Action,
  type Bytes,
  type JsonObject,
  type PinnedKey,
  type Receipt,
} from "@araxia/core";
import verdicts from "../shared/verdicts.json" with { type: "json" };
import { markFrom } from "./lib/mark.js";

interface TillCheck {
  id: string;
  status: "pass" | "fail" | "skip";
  sentence: string;
}
interface Answer {
  outcome: "paid" | "refused";
  failed: TillCheck | null;
  checks: TillCheck[];
  paid: number;
}
interface Recorded {
  recordedAt: string;
  how: string;
  action: Action;
  signature: string;
  answers: Record<string, Answer>;
}

document.documentElement.classList.add("js");

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the element type it expects
const must = <T extends Element>(sel: string, root: ParentNode = document): T => {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error(`missing ${sel}`);
  return el;
};
const all = <T extends Element>(sel: string, root: ParentNode = document): T[] => [...root.querySelectorAll<T>(sel)];
const smooth = (): ScrollBehavior => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const press = must<HTMLElement>("#press");
const statusEl = must<HTMLElement>("#status");
const approveBtn = must<HTMLButtonElement>("[data-approve]");
const stamp = must<HTMLElement>("#stamp");
const sheets = all<HTMLElement>(".sheet", press);
const whiteSheet = must<HTMLElement>("#sheet-white");
const canarySheet = must<HTMLElement>("#sheet-canary");

const state: {
  visit: string;
  rpId: string;
  origin: string;
  pinned: PinnedKey | null;
  action: Action | null;
  receipt: Receipt | null;
  recorded: Recorded | null;
  busy: boolean;
  /** The till has carried this approval out, so it will not carry it out again. */
  spent: boolean;
} = { visit: "", rpId: "", origin: "", pinned: null, action: null, receipt: null, recorded: null, busy: false, spent: false };

const say = (text: string, bad = false): void => {
  statusEl.textContent = text;
  statusEl.classList.toggle("bad", bad);
};

async function call<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `The till answered ${res.status}.`);
  return data;
}

/** The form shows times the way a person writes them. The exact text that is signed stays on hover and in the receipt. */
const clock = new Intl.DateTimeFormat([], { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });

function fillSheets(action: Action): void {
  const rows = new Map(describe(action).map((r) => [r.key, r.lines.join("\n")]));
  const serial = action.nonce.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase();
  for (const sheet of sheets) {
    for (const [key, value] of [...rows, ["serial", serial], ["nonce", action.nonce]] as [string, string][]) {
      const el = sheet.querySelector<HTMLElement>(`[data-f="${key}"]`);
      if (!el) continue;
      const at = key === "asked" || key === "until" ? parseTime(value) : null;
      el.textContent = at === null ? value : clock.format(at);
      if (at !== null) el.title = `Signed as ${value}`;
    }
  }
}

function setValue(sheet: HTMLElement, key: string, value: string, off = false): void {
  must<HTMLElement>(`[data-f="${key}"]`, sheet).textContent = value;
  must<HTMLElement>(`[data-box="${key}"]`, sheet).classList.toggle("off", off);
}

async function drawMark(signature: Bytes): Promise<void> {
  const mark = await markFrom(signature);
  for (const sheet of sheets) {
    const svg = must<SVGElement>("[data-mark]", sheet);
    svg.replaceChildren(
      ...mark.strokes.map((d) => {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", d);
        path.setAttribute("pathLength", "1");
        return path;
      }),
    );
    must<HTMLElement>('[data-f="markid"]', sheet).textContent = `Mark ${mark.id}`;
  }
  press.classList.add("signed");
}

function showTop(id: string): void {
  press.removeAttribute("data-lay");
  press.dataset.top = id;
  for (const b of all<HTMLButtonElement>("[data-tab]")) b.setAttribute("aria-pressed", String(b.dataset.tab === id));
  for (const s of sheets) {
    const hidden = s.dataset.sheet !== id;
    s.toggleAttribute("inert", hidden);
    s.setAttribute("aria-hidden", String(hidden));
  }
}

for (const b of all<HTMLButtonElement>("[data-tab]")) b.addEventListener("click", () => showTop(b.dataset.tab ?? "white"));
showTop("white");

function showStamp(kind: "refused" | "paid", text: string): void {
  stamp.className = `stamp ${kind}`;
  stamp.textContent = text;
  void stamp.offsetWidth;
  stamp.classList.add("show");
}

/* The clock on the form. */
let ticker = 0;
function runClock(action: Action): void {
  clearInterval(ticker);
  const until = parseTime(action.until)!;
  const tick = (): void => {
    const left = Math.ceil((until - Date.now()) / 1000);
    const text = left > 0 ? `(${left} s left)` : "(over)";
    for (const el of all<HTMLElement>('[data-f="left"]')) el.textContent = text;
    if (left <= 0) {
      clearInterval(ticker);
      if (!state.receipt && !state.busy) readyToAsk();
    }
  };
  tick();
  ticker = window.setInterval(tick, 1000);
}

function setButton(label: string, small: string, enabled = true): void {
  approveBtn.hidden = false;
  approveBtn.disabled = !enabled;
  approveBtn.dataset.stage = stage;
  approveBtn.replaceChildren(label, Object.assign(document.createElement("small"), { textContent: small }));
}

let stage: "start" | "approve" | "again" = "start";
function readyToStart(): void {
  stage = "start";
  setButton("Make a key", state.recorded ? "Step 1 of 2. Plays a recorded run, because this browser cannot make passkeys." : "Step 1 of 2. Your device makes a key for this visit.");
}
function readyToAsk(): void {
  stage = "again";
  say("The minute ran out before you approved. Ask again for a fresh form.");
  setButton("Ask again", "The till prints a new form.");
}

async function newOrder(which: string): Promise<Action> {
  const { action } = await call<{ action: Action }>("/api/till/order", { visit: state.visit, order: which });
  return action;
}

async function showOrder(): Promise<void> {
  const action = await newOrder("maple");
  state.action = action;
  fillSheets(action);
  runClock(action);
  stage = "approve";
  say("Read the form. Then touch to approve exactly this.");
  setButton("Approve with your fingerprint", "Step 2 of 2. Or your face, or your screen lock.");
}

async function begin(): Promise<void> {
  if (state.recorded) return playRecorded(state.recorded);
  say("Your device is making a key for this visit. The till keeps only its public half.");
  const s = await call<{ visit: string; challenge: string; rpId: string; rpName: string; userId: string }>("/api/till/start", {});
  const credential = await navigator.credentials.create({
    publicKey: creationOptions({ rpId: s.rpId, rpName: s.rpName, challenge: fromB64u(s.challenge), userId: fromB64u(s.userId), userName: "Araxia demo visitor" }),
  });
  if (!(credential instanceof PublicKeyCredential)) throw new Error("The browser did not make a key.");
  const pinned = await call<{ pinned: PinnedKey; rpId: string; origin: string }>("/api/till/pin", { visit: s.visit, registration: readRegistration(credential) });
  Object.assign(state, { visit: s.visit, rpId: pinned.rpId, origin: pinned.origin, pinned: pinned.pinned });
  await showOrder();
}

async function approve(): Promise<void> {
  const action = state.action;
  const pinned = state.pinned;
  if (!action || !pinned) return;
  say("Touch your sensor to approve this form.");
  const challenge = await challengeFor(action as unknown as JsonObject);
  const credential = await navigator.credentials.get({ publicKey: requestOptions(state.rpId, challenge, pinned.credentialId) });
  if (!(credential instanceof PublicKeyCredential)) throw new Error("The browser did not sign.");
  const r = credential.response as AuthenticatorAssertionResponse;
  const signature = new Uint8Array(r.signature);
  state.receipt = {
    action: action as unknown as JsonObject,
    response: {
      credentialId: toB64u(new Uint8Array(credential.rawId)),
      authenticatorData: toB64u(new Uint8Array(r.authenticatorData)),
      clientDataJSON: toB64u(new Uint8Array(r.clientDataJSON)),
      signature: toB64u(signature),
    },
  };
  await signed(signature);
}

async function signed(signature: Bytes): Promise<void> {
  clearInterval(ticker);
  // the bar stays so the messages that follow are on screen, but the button has done its job
  approveBtn.hidden = true;
  await drawMark(signature);
  say(state.recorded ? "Signed in the recorded run. The same mark is on all four copies." : "Signed. Your touch left the same mark on all four copies. Now you are the agent.");
  const cheats = must<HTMLElement>("#cheats");
  cheats.hidden = false;
  must<HTMLButtonElement>("[data-cheat]").focus({ preventScroll: true });
  runClock(state.action!);
  setTimeout(() => cheats.scrollIntoView({ behavior: smooth(), block: "start" }), 1700);
}

async function playRecorded(rec: Recorded): Promise<void> {
  state.action = rec.action;
  state.receipt = { action: rec.action as unknown as JsonObject, response: { credentialId: "", authenticatorData: "", clientDataJSON: "", signature: rec.signature } };
  fillSheets(rec.action);
  await signed(fromB64u(rec.signature));
  say(`Recorded run. ${rec.how} It is not your fingerprint, and the answers below were recorded too.`);
}

/* Cheats */

const VERDICTS: Record<string, string> = verdicts.verdicts;

const LABELS: Record<string, string> = { payee: "Pay to", amount: "Amount", currency: "Currency", memo: "For" };

function diffs(left: Action, right: Action): string[] {
  const a = left as unknown as Record<string, string>;
  const b = right as unknown as Record<string, string>;
  return Object.keys(LABELS).filter((k) => a[k] !== b[k]);
}

function why(answer: Answer, copy: Action, expected: Action): string {
  const id = answer.failed?.id;
  if (answer.outcome === "paid") return "The till checked your key, built the action itself, found them equal, wrote the single-use number down, and paid. It will not pay this approval again.";
  if (id === "action") {
    const d = diffs(copy, expected)
      .map((k) => `${LABELS[k]}: the till expected "${(expected as unknown as Record<string, string>)[k]}", the copy says "${(copy as unknown as Record<string, string>)[k]}"`)
      .join(". ");
    return `${d || "The copy differs from the order"}. Your fingerprint signed the till's version. Changing the agent's copy afterwards changes nothing about what you signed, and laid over the shop's copy the difference shows.`;
  }
  if (id === "nonce") return "Each approval carries a single-use number. The till writes it down before it acts, and it had already written this one down. A second handover pays nothing.";
  if (id === "time") return "The form said it was good until a set time, and that time is inside what you signed. After it the till will not act, whoever is holding the form.";
  return answer.failed?.sentence ?? "";
}

function renderAnswer(answer: Answer, copy: Action, expected: Action, lead: string | null): void {
  must<HTMLElement>("#answer").hidden = false;
  const verdict = must<HTMLElement>("#verdict");
  verdict.className = `verdict ${answer.outcome}`;
  verdict.textContent = lead ?? (answer.failed ? (VERDICTS[answer.failed.id] ?? answer.failed.sentence) : "The till carried out this order once.");
  must<HTMLElement>("#why").textContent = why(answer, copy, expected);
  must<HTMLOListElement>("#checks").replaceChildren(
    ...answer.checks.map((c) => {
      const li = document.createElement("li");
      li.className = c.status;
      const b = document.createElement("b");
      b.textContent = c.status === "pass" ? "passed" : c.status === "fail" ? "failed" : "not run";
      li.append(b, ` ${c.sentence}`);
      return li;
    }),
  );
  showStamp(answer.outcome, answer.outcome === "paid" ? "Paid" : "Refused");
  must<HTMLElement>("#answer").scrollIntoView({ behavior: smooth(), block: "end" });
  must<HTMLElement>("#h-answer").focus({ preventScroll: true });
}

/** The real button is only useful until the till has paid. */
function syncCheatButtons(): void {
  for (const b of all<HTMLButtonElement>("[data-cheat]")) {
    const real = b.dataset.cheat === "real";
    b.disabled = state.busy || (real && state.spent);
    if (real) must<HTMLElement>("span", b).textContent = state.spent ? "Already paid, once. The receipt is below." : "Hand it over as it is. It goes through, once.";
  }
}

function markSpent(): void {
  state.spent = true;
  offerReceipt();
}

function layOver(copy: Action, expected: Action): void {
  const changed = diffs(copy, expected);
  for (const key of Object.keys(LABELS)) {
    const off = changed.includes(key);
    setValue(whiteSheet, key, String((copy as unknown as Record<string, string>)[key]), off);
    setValue(canarySheet, key, String((expected as unknown as Record<string, string>)[key]), off);
  }
  press.dataset.top = "white";
  press.dataset.lay = "canary";
  for (const b of all<HTMLButtonElement>("[data-tab]")) b.setAttribute("aria-pressed", String(b.dataset.tab === "white"));
  for (const s of sheets) {
    s.toggleAttribute("inert", false);
    s.removeAttribute("aria-hidden");
  }
}

function resetCopies(): void {
  press.removeAttribute("data-lay");
  stamp.className = "stamp";
  if (state.action) {
    fillSheets(state.action);
    for (const el of all<HTMLElement>(".off", press)) el.classList.remove("off");
  }
  showTop(press.dataset.top ?? "white");
}

async function submit(order: Action, receipt: Receipt): Promise<Answer> {
  const text = encodeReceipt(receipt);
  return call<Answer>("/api/till/pay", { visit: state.visit, order: order.nonce, receipt: text });
}

async function recordedAnswer(key: string): Promise<Answer> {
  await sleep(450);
  const a = state.recorded?.answers[key];
  if (!a) throw new Error("That one was not recorded.");
  return a;
}

async function cheat(kind: string): Promise<void> {
  const action = state.action;
  const receipt = state.receipt;
  if (!action || !receipt) return;
  resetCopies();
  const fake = (patch: Record<string, string>): Receipt => ({ ...receipt, action: { ...receipt.action, ...patch } });
  let copy: Action = action;
  let expected: Action = action;
  let answer: Answer;
  let lead: string | null = null;
  const live = state.recorded === null;

  if (kind === "amount" || kind === "payee") {
    const patch = kind === "amount" ? { amount: "4200.00" } : { payee: "Maple Powr" };
    copy = { ...action, ...patch };
    answer = live ? await submit(action, fake(patch)) : await recordedAnswer(kind);
  } else if (kind === "other") {
    expected = live ? await newOrder("cedar") : ({ ...action, payee: "Cedar Self Storage", memo: "Unit 14, December" } as Action);
    answer = live ? await submit(expected, receipt) : await recordedAnswer(kind);
  } else if (kind === "twice") {
    if (state.spent) say("The first handover was paid earlier. Now the same approval again.");
    else {
      const first = live ? await submit(action, receipt) : await recordedAnswer("real");
      if (first.outcome === "paid") markSpent();
      say(first.outcome === "paid" ? "The first handover was paid. Now the same approval again." : "The first handover was not paid.");
    }
    await sleep(700);
    answer = live ? await submit(action, receipt) : await recordedAnswer("twice");
    if (state.spent && answer.outcome === "refused") lead = "Paid once. The second handover was refused.";
  } else if (kind === "late") {
    const until = parseTime(action.until)!;
    while (live && Date.now() < until + 1200) {
      say(`Waiting for the form to run out: ${Math.max(0, Math.ceil((until - Date.now()) / 1000))} s.`);
      await sleep(500);
    }
    answer = live ? await submit(action, receipt) : await recordedAnswer("late");
  } else {
    answer = live ? await submit(action, receipt) : await recordedAnswer("real");
  }

  if (answer.failed?.id === "action") layOver(copy, expected);
  else if (copy !== action) setValue(whiteSheet, "amount", (copy as unknown as Record<string, string>).amount ?? "");
  renderAnswer(answer, copy, expected, lead);
  if (answer.outcome === "paid") markSpent();
  const ranOut = answer.failed?.id === "time" && !state.spent;
  say(answer.outcome === "paid" ? "Paid, once." : ranOut ? "The approval ran out and nothing was paid. Start over to try again." : state.spent ? "Refused, and the first payment still stands." : "Refused. Try another way.");
}

function offerReceipt(): void {
  if (!state.receipt || !state.pinned) return;
  const file = {
    note: "An Araxia demo receipt with the key it was checked against. The key came from the same visit, so this proves the receipt is consistent with that key, not that the key is yours.",
    receipt: encodeReceipt(state.receipt),
    pinned: state.pinned,
    rpId: state.rpId,
    origin: state.origin,
  };
  const text = JSON.stringify(file, null, 2);
  must<HTMLAnchorElement>("#dl").href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  must<HTMLAnchorElement>("#check-it").href = `/verify#${toB64u(new TextEncoder().encode(JSON.stringify(file)))}`;
  must<HTMLElement>("#take").hidden = false;
}

for (const b of all<HTMLButtonElement>("[data-cheat]")) {
  b.addEventListener("click", () => {
    if (state.busy) return;
    state.busy = true;
    syncCheatButtons();
    cheat(b.dataset.cheat ?? "real")
      .catch((e: unknown) => say(e instanceof Error ? e.message : "Something went wrong.", true))
      .finally(() => {
        state.busy = false;
        syncCheatButtons();
      });
  });
}

approveBtn.addEventListener("click", () => {
  if (state.busy) return;
  state.busy = true;
  approveBtn.disabled = true;
  const run = stage === "approve" ? approve() : stage === "again" ? showOrder() : begin();
  run
    .catch((e: unknown) => {
      const name = e instanceof DOMException ? e.name : "";
      say(name === "NotAllowedError" ? "That was cancelled or timed out. Press the button to try again." : e instanceof Error ? e.message : "Something went wrong.", true);
    })
    .finally(() => {
      state.busy = false;
      approveBtn.disabled = false;
      if (!approveBtn.hidden) approveBtn.focus({ preventScroll: true });
    });
});

must<HTMLButtonElement>("#again").addEventListener("click", () => location.reload());

async function init(): Promise<void> {
  const supported = typeof PublicKeyCredential !== "undefined" && "credentials" in navigator;
  if (!supported) {
    try {
      state.recorded = (await (await fetch("/recorded.json")).json()) as Recorded;
    } catch {
      say("This browser cannot make passkeys, and the recorded run could not be loaded.", true);
      return;
    }
    say("This browser cannot make passkeys, so you can play a recorded run instead. It is labelled as recorded wherever it shows.");
  } else {
    document.getElementById("recorded")?.remove();
  }
  readyToStart();
}

void init();
