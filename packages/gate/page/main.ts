import {
  actionProblems,
  challengeFor,
  creationOptions,
  describe,
  fromB64u,
  parseTime,
  readRegistration,
  requestOptions,
  toB64u,
  visible,
  type Action,
  type JsonObject,
  type Row,
} from "@araxia/core";
import { touchMark } from "./mark.js";
import { Gone, localTransport, mailboxTransport, type ToPage, type Transport } from "./transport.js";

type Child = Node | string;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...kids);
  return node;
}

const app = document.getElementById("app")!;
const show = (...kids: Node[]): void => app.replaceChildren(...kids);

function status(title: string, detail: string): void {
  show(el("div", { class: "status", role: "status" }, el("strong", {}, title), detail));
}

/** Text with [U+XXXX] markers drawn so they cannot be mistaken for ordinary text. */
function plain(text: string): Node[] {
  return text.split(/(\[U\+[0-9A-F]{4,6}\])/).flatMap((part) => (/^\[U\+/.test(part) ? [el("span", { class: "hidden-char" }, part)] : breakAfterSlashes(part)));
}

/** A path wraps at its slashes instead of in the middle of a name. */
function breakAfterSlashes(text: string): Node[] {
  return text.split("/").flatMap((piece, i, all) => [document.createTextNode(i < all.length - 1 ? `${piece}/` : piece), ...(i < all.length - 1 ? [document.createElement("wbr")] : [])]);
}

const shellWord = (a: string): string => (/^[\w@%+=:,./~-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`);

/** The plain sentence above the form: what the agent wants, in the words the person would type. */
function headline(action: Action): HTMLElement | null {
  if (action.kind === "run") {
    const [prog = "", ...rest] = action.argv;
    if (prog === "araxia") {
      const what = rest[0] === "setup" ? "Prove this key works. Nothing will run." : "Araxia asks you to confirm a change to itself. Nothing will run.";
      return el("div", { class: "headline" }, el("p", { class: "lead" }, what), el("p", { class: "cmd" }, ...plain(action.argv.map(shellWord).join(" "))));
    }
    const shown = [prog.slice(prog.lastIndexOf("/") + 1), ...rest].map(shellWord).join(" ");
    // the full path is in the argument list below; it is repeated here only when the program is not in a usual place
    const usual = /^\/(usr\/local\/bin|usr\/bin|bin|opt\/homebrew\/bin)\/[^/]+$/.test(prog);
    const from = prog.includes("/") && !usual ? [el("p", { class: "from" }, "Program: ", ...plain(prog))] : [];
    return el("div", { class: "headline" }, el("p", { class: "lead" }, "Your agent wants to run"), el("p", { class: "cmd" }, ...plain(shown)), ...from);
  }
  if (action.kind === "request") return el("div", { class: "headline" }, el("p", { class: "lead" }, "Your agent wants to send"), el("p", { class: "cmd" }, ...plain(`${action.method} ${action.url}`)));
  return null;
}

const hourMinute = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Counts down to the end of the request and withholds the button when it runs out. */
function countdown(until: number, line: HTMLElement, yes: HTMLButtonElement, ranOut: () => void): () => void {
  const at = hourMinute(until);
  const tick = (): void => {
    const left = Math.max(0, Math.ceil((until - nowMs()) / 1000));
    line.textContent = left > 0 ? `Answer within ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} (until ${at})` : "This request has run out. Ask again from your computer.";
    line.classList.toggle("late", left === 0);
    if (left > 0) return;
    yes.disabled = true;
    window.clearInterval(timer);
    ranOut();
  };
  const timer = window.setInterval(tick, 1000);
  tick();
  return () => window.clearInterval(timer);
}

function boxFor(row: Row, action: Action, carbon: boolean): HTMLElement {
  // A list shows each entry in its own outline. An empty list shows the field's "None" as plain text, so it cannot pass for an entry.
  const raw = (action as unknown as Record<string, unknown>)[row.key];
  const items = Array.isArray(raw) && raw.length > 0;
  const alert = row.key === "dirty" && items;
  // what a script would run is the part of a deploy that matters most, so it is drawn larger than the other plain boxes
  const mid = row.key === "script" && row.lines[0] !== "none";
  const box = el("div", { class: `box ${row.loud === "plain" ? "" : row.loud} ${alert ? "alert" : ""} ${mid ? "mid" : ""}`.trim() });
  box.append(el("span", { class: "label" }, row.label));
  const value = el("span", { class: carbon ? "value carbon" : "value" });
  row.lines.forEach((line) => {
    const item = el("span", { class: items ? (line === "" ? "line item blank" : "line item") : "line" });
    item.append(...plain(line));
    value.append(item);
  });
  box.append(value);
  return box;
}

const isSelf = (action: Action): boolean => action.kind === "run" && action.argv[0] === "araxia";

/**
 * The order and weight of the boxes on the approval page. A script the command would run and the files that differ
 * come straight after the headline, because they decide what really executes. A question about araxia itself has no
 * folder, commit or script to speak of, so those go to the fine print.
 */
function arrange(all: Row[], action: Action): Row[] {
  if (action.kind !== "run") return all;
  if (isSelf(action)) return all.map((r) => (["argv", "dirty", "commit", "script", "cwd"].includes(r.key) ? { ...r, loud: "quiet" as const } : r));
  const [kind, ...rows] = all as [Row, ...Row[]];
  const byKey = (k: string): Row[] => rows.filter((r) => r.key === k);
  const hasScript = action.script !== "none";
  const front = [...(hasScript ? byKey("script") : []), ...(action.dirty.length > 0 ? byKey("dirty") : [])];
  const taken = new Set(front.map((r) => r.key));
  return [kind, ...front, ...rows.filter((r) => !taken.has(r.key))];
}

/** A path that starts at the folder the command runs in is written from there, so the line that matters is not buried in a prefix. */
function nearer(row: Row, action: Action): Row {
  if (action.kind !== "run" || row.key !== "script") return row;
  return { ...row, lines: row.lines.map((l) => (l.startsWith(`${action.cwd}/`) ? `./${l.slice(action.cwd.length + 1)}` : l)) };
}

function sheet(title: string, rows: Row[], action: Action, cls: string, carbon: boolean): HTMLElement {
  const s = el("section", { class: `sheet ${cls}`.trim() }, el("p", { class: "sheet-title" }, title));
  const fine = rows.filter((r) => r.loud === "quiet");
  for (const r of rows.filter((x) => x.loud !== "quiet")) s.append(boxFor(r, action, carbon));
  if (fine.length > 0) s.append(el("details", { class: "fine" }, el("summary", {}, "Fine print"), ...fine.map((r) => boxFor(r, action, carbon))));
  return s;
}

function stamp(signature: Uint8Array): void {
  for (const holder of document.querySelectorAll(".stamp")) holder.replaceChildren(touchMark(signature));
}

const nowMs = (): number => Date.now();

async function ask(t: Transport, msg: Extract<ToPage, { type: "ask" }>): Promise<void> {
  const problems = actionProblems(msg.action);
  const stored = localStorage.getItem(`araxia.executor.${t.id}`);
  const action = msg.action as Action;
  if (problems.length === 0) {
    if (t.kind === "phone" && stored !== null && stored !== action.for) problems.push({ field: "for", sentence: "This request is for a different machine than the one this phone was paired with." });
    const until = parseTime(action.until);
    if (until !== null && nowMs() > until) problems.push({ field: "until", sentence: "This request has already expired." });
  }
  const rows = problems.length === 0 ? arrange(describe(action).map((r) => nearer(r, action)), action) : [];
  const raw = typeof msg.action === "object" && msg.action !== null ? Object.entries(msg.action as Record<string, unknown>) : [];
  const title = rows[0]?.lines[0] ?? "This cannot be shown";
  const top = sheet(rows.length > 0 && isSelf(action) ? "Confirm with your key" : title, rows.slice(1), action, "", false);
  const copies = el("div", { hidden: "" });
  if (rows.length > 0) {
    const loudRows = rows.filter((r) => r.loud === "loud");
    copies.append(sheet("Copy for the machine", loudRows, action, "sheet-canary", true), sheet("Your copy", loudRows, action, "sheet-pink", true));
  }
  const stack = el("div", { class: "stack" }, top, copies);
  const lift = el("button", { class: "lift-hint", type: "button" }, "Lift the top sheet to see the copies");
  lift.addEventListener("click", () => {
    copies.hidden = !copies.hidden;
    stack.classList.toggle("lift", !copies.hidden);
    lift.textContent = copies.hidden ? "Lift the top sheet to see the copies" : "Put the top sheet back";
  });
  const stampHolder = el("div", { class: "stamp" });
  top.append(stampHolder);
  copies.querySelectorAll(".sheet").forEach((s) => s.append(el("div", { class: "stamp" })));
  const head = problems.length === 0 ? headline(action) : null;
  const clock = el("p", { class: "clock" });
  if (head) top.insertBefore(el("div", { class: "ask" }, head, clock), top.children[1] ?? null);
  for (const p of problems) top.insertBefore(el("p", { class: "problem", role: "alert" }, p.sentence), top.children[1] ?? null);
  if (rows.length > 0) top.insertBefore(lift, top.querySelector(":scope > .box, :scope > .fine"));
  // Even when the button is withheld, the person sees what was sent, with every hidden character written out.
  for (const [key, value] of problems.length > 0 ? raw : []) {
    const lines = (Array.isArray(value) ? value : [value]).map((v) => visible(typeof v === "string" ? v : JSON.stringify(v), true));
    top.append(boxFor({ key, label: visible(key), loud: "plain", lines }, action, false));
  }

  const why = el("input", { class: "field", type: "text", maxlength: "200", autocomplete: "off", id: "why" });
  const whyBox = el("div", { class: "why" }, el("label", { for: "why" }, "If you say no, tell the agent why (optional)"), why);
  stack.append(whyBox);

  const yes = el("button", { class: "btn yes", type: "button" }, "Approve with fingerprint");
  const no = el("button", { class: "btn no", type: "button" }, "No");
  yes.disabled = problems.length > 0;
  show(stack, el("div", { class: "bar" }, no, yes));
  const until = parseTime(action.until);
  let over = false;

  const answer = await new Promise<{ ok: true; sig: Uint8Array } | { ok: false; ranOut?: true }>((resolve) => {
    const stopClock =
      head && until !== null
        ? countdown(until, clock, yes, () => {
            // the laptop page has nothing to wait for after this, so it keeps showing what ran out
            if (t.kind !== "phone") return;
            over = true;
            resolve({ ok: false, ranOut: true });
          })
        : () => undefined;
    no.addEventListener("click", () => {
      yes.disabled = no.disabled = true;
      stopClock();
      void t.send({ type: "refuse", note: why.value }).then(() => resolve({ ok: false }));
    });
    yes.addEventListener("click", () => {
      yes.disabled = true;
      void (async () => {
        try {
          const challenge = await challengeFor(action as unknown as JsonObject);
          const got = (await navigator.credentials.get({ publicKey: requestOptions(location.hostname, challenge, msg.credentialId) })) as PublicKeyCredential;
          const r = got.response as AuthenticatorAssertionResponse;
          const response = {
            credentialId: toB64u(new Uint8Array(got.rawId)),
            authenticatorData: toB64u(new Uint8Array(r.authenticatorData)),
            clientDataJSON: toB64u(new Uint8Array(r.clientDataJSON)),
            signature: toB64u(new Uint8Array(r.signature)),
          };
          if (over) return; // it ran out while the fingerprint sheet was open, and the page has moved on
          no.disabled = true;
          stopClock();
          await t.send({ type: "answer", response });
          resolve({ ok: true, sig: fromB64u(response.signature) });
        } catch (e) {
          yes.disabled = false;
          const note = el("p", { class: "problem", role: "alert" }, `The fingerprint step did not finish: ${e instanceof Error ? e.message : "unknown error"}. You can try again.`);
          stack.insertBefore(note, whyBox);
        }
      })();
    });
  });
  if (!answer.ok && answer.ranOut) {
    t.skip();
    return status("That request ran out", "Nothing was run. Keep this page open: the next one your computer sends shows up here.");
  }
  if (answer.ok) stamp(answer.sig);
  copies.hidden = false;
  show(...(answer.ok ? [el("div", { class: "status ok", role: "status" }, el("strong", {}, "Approved"), `Your fingerprint signed exactly what was shown.${t.kind === "phone" ? " Keep this page open: the next request shows up here." : ""}`), stack] : [el("div", { class: "status no", role: "status" }, el("strong", {}, "Refused"), `Nothing was run.${t.kind === "phone" ? " Keep this page open for the next request." : ""}`)]));
  for (const bar of document.querySelectorAll(".bar, .why, .lift-hint")) bar.remove();
}

async function enroll(t: Transport, msg: Extract<ToPage, { type: "enroll" }>): Promise<void> {
  const button = el("button", { class: "btn yes", type: "button" }, "Create the key on this device");
  const stack = el(
    "div",
    { class: "stack" },
    el(
      "section",
      { class: "sheet" },
      el("p", { class: "sheet-title" }, "Pair this device"),
      el("div", { class: "box loud" }, el("span", { class: "label" }, t.kind === "local" ? "This computer" : "Site"), el("span", { class: "value" }, location.host)),
      el("p", { class: "note" }, "This makes a passkey on this device. After that, your fingerprint or face approves the requests your computer shows here. The passkey never leaves this device."),
      el("div", { class: "box quiet" }, el("span", { class: "label" }, "Computer"), el("span", { class: "value" }, msg.executor)),
      button,
    ),
  );
  show(stack);
  await new Promise<void>((resolve) => {
    button.addEventListener("click", () => {
      button.disabled = true;
      void (async () => {
        try {
          const cred = (await navigator.credentials.create({
            publicKey: creationOptions({ rpId: location.hostname, rpName: "Araxia", challenge: fromB64u(msg.challenge), userId: fromB64u(msg.userId), userName: msg.userName }),
          })) as PublicKeyCredential;
          await t.send({ type: "enrolled", registration: readRegistration(cred) });
          localStorage.setItem(`araxia.executor.${t.id}`, msg.executor);
          resolve();
        } catch (e) {
          button.disabled = false;
          stack.append(el("p", { class: "problem", role: "alert" }, `The key was not made: ${e instanceof Error ? e.message : "unknown error"}. You can try again.`));
        }
      })();
    });
  });
  status("Paired", t.kind === "phone" ? "Go back to your computer. It will show the next request here." : "You can close this page.");
}

/** Shown after ten quiet minutes. Touching the button, or coming back to the page, starts listening again. */
function askToListen(): Promise<void> {
  return new Promise((resolve) => {
    const again = el("button", { class: "btn yes", type: "button" }, "Listen again");
    show(el("div", { class: "status", role: "status" }, el("strong", {}, "Not listening"), "Nothing came for ten minutes, so this page stopped checking. A request your computer sends now is still here when you start again."), el("div", { class: "bar" }, again));
    const on = (): void => {
      if (document.hidden) return;
      document.removeEventListener("visibilitychange", on);
      status("Waiting for your computer", "Nothing to approve yet.");
      resolve();
    };
    again.addEventListener("click", on);
    document.addEventListener("visibilitychange", on);
  });
}

async function main(): Promise<void> {
  if (!window.isSecureContext || typeof PublicKeyCredential === "undefined") {
    return status("This browser cannot make or use passkeys", "Open this link in a current browser on a phone or laptop, over https or on localhost.");
  }
  const hash = location.hash.slice(1);
  let t: Transport;
  if (hash.startsWith("local.")) t = localTransport(hash.slice(6));
  else if (/^[A-Za-z0-9_-]{43}(\.\d+)?$/.test(hash)) {
    const [secret, n] = hash.split(".");
    t = await mailboxTransport(secret!, Number(n ?? 0), askToListen);
  } else return status("This link is incomplete", "Open the link or scan the code your computer printed. The part after the # carries the key and cannot be typed by hand.");
  status("Waiting for your computer", "Nothing to approve yet.");
  for (;;) {
    const msg = await t.next();
    const until = msg.type === "ask" ? parseTime(String((msg.action as { until?: unknown } | null)?.until)) : null;
    if (t.kind === "phone" && until !== null && nowMs() > until) {
      t.skip();
      status("Waiting for your computer", `A request ran out at ${hourMinute(until)} before this page could show it. If that time is still to come, this phone's clock is wrong.`);
      continue;
    }
    if (msg.type === "ask") await ask(t, msg);
    else await enroll(t, msg);
    if (t.kind === "local") return;
  }
}

main().catch((e: unknown) => {
  status(e instanceof Gone ? "Nothing to approve" : "Something went wrong", e instanceof Error ? e.message : "Unknown error");
});
