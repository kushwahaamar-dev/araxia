import { CHECK_IDS, describe, fromB64u, sha256, verify, type Action, type Alg, type PinnedKey, type Verdict } from "@araxia/core";

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the element type it expects
const el = <T extends HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`missing #${id}`);
  return e as T;
};
const receipt = el<HTMLTextAreaElement>("receipt");
const cred = el<HTMLInputElement>("cred");
const spki = el<HTMLInputElement>("spki");
const alg = el<HTMLSelectElement>("alg");
const rp = el<HTMLInputElement>("rp");
const origin = el<HTMLInputElement>("origin");
const expected = el<HTMLTextAreaElement>("expected");

let nowOverride: number | null = null;
let keyCameWithFile = false;

interface Loaded {
  receipt?: unknown;
  pinned?: Partial<PinnedKey>;
  rpId?: unknown;
  origin?: unknown;
  input?: { keys?: Partial<PinnedKey>[]; rpIds?: string[]; origins?: string[]; expected?: unknown; now?: string };
}

/** Takes a receipt file from the demo, a test vector, or a bare receipt. */
function load(text: string): void {
  const trimmed = text.trim();
  nowOverride = null;
  keyCameWithFile = false;
  if (!trimmed.startsWith("{")) {
    receipt.value = trimmed;
    return;
  }
  const f = JSON.parse(trimmed) as Loaded;
  receipt.value = typeof f.receipt === "string" ? f.receipt : "";
  const key = f.pinned ?? f.input?.keys?.[0];
  if (key) {
    cred.value = key.credentialId ?? "";
    spki.value = key.publicKey ?? "";
    alg.value = key.alg ?? "ES256";
    keyCameWithFile = true;
  }
  rp.value = typeof f.rpId === "string" ? f.rpId : (f.input?.rpIds?.[0] ?? "");
  origin.value = typeof f.origin === "string" ? f.origin : (f.input?.origins?.[0] ?? "");
  expected.value = f.input?.expected ? JSON.stringify(f.input.expected) : "";
  if (f.input?.now) nowOverride = Date.parse(f.input.now);
}

el<HTMLInputElement>("file").addEventListener("change", (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  void file.text().then((t) => {
    try {
      load(t);
    } catch {
      receipt.value = t;
    }
  });
});

function loadFromHash(): void {
  if (location.hash.length <= 1) return;
  try {
    load(new TextDecoder().decode(fromB64u(location.hash.slice(1))));
  } catch {
    /* an unreadable fragment is ignored; the visitor can paste instead */
  }
}
loadFromHash();
window.addEventListener("hashchange", loadFromHash);

const LABELS: Record<(typeof CHECK_IDS)[number], string> = {
  format: "Format",
  plain: "Readable",
  action: "Expected action",
  credential: "Key",
  authenticatorData: "Authenticator",
  clientData: "Browser data",
  rpId: "Site",
  origin: "Page",
  type: "Request type",
  crossOrigin: "Frame",
  challenge: "Challenge",
  userPresent: "Person present",
  userVerified: "Person verified",
  signature: "Signature",
  time: "Time window",
};

const hex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

async function run(): Promise<void> {
  const keys: PinnedKey[] = [];
  let keyline = "No key was given, so the key checks cannot pass.";
  if (cred.value && spki.value) {
    keys.push({ credentialId: cred.value.trim(), alg: alg.value as Alg, publicKey: spki.value.trim() });
    const fp = hex((await sha256(fromB64u(spki.value.trim()).slice())).subarray(0, 8));
    keyline = `Checked against credential ${cred.value.trim()}, key fingerprint ${fp}.${keyCameWithFile ? " This key came in the same file as the receipt, so a pass shows the receipt is consistent with it and not that the key is yours." : " Compare the credential id with what your device lists."}`;
  }
  let exp: Action | null = null;
  if (expected.value.trim()) exp = JSON.parse(expected.value) as Action;
  const verdict: Verdict = await verify(receipt.value.trim(), {
    expected: exp,
    keys,
    rpIds: rp.value ? [rp.value.trim()] : [],
    origins: origin.value ? [origin.value.trim()] : [],
    now: nowOverride ?? Date.now(),
  });
  show(verdict, keyline);
}

function show(v: Verdict, keyline: string): void {
  el("result").hidden = false;
  const failed = v.checks.filter((c) => c.status === "fail");
  const onlyTime = failed.length === 1 && failed[0]?.id === "time";
  const summary = el("summary");
  if (v.ok) summary.textContent = "Every check passed.";
  else if (onlyTime) summary.textContent = "Every check passed except the time window, which closes soon after an approval. That is expected for an old receipt.";
  else summary.textContent = `${failed.length} ${failed.length === 1 ? "check" : "checks"} failed. The first is ${LABELS[failed[0]!.id].toLowerCase()}.`;
  summary.className = `verdict ${v.ok || onlyTime ? "good" : "bad"}`;
  el("keyline").textContent = keyline;
  el("lines").replaceChildren(
    ...v.checks.map((c) => {
      const li = document.createElement("li");
      li.className = c.status;
      const b = document.createElement("b");
      b.textContent = c.status === "pass" ? "passed" : c.status === "fail" ? "failed" : "not run";
      const text = document.createElement("span");
      text.textContent = c.sentence;
      const id = document.createElement("span");
      id.className = "id";
      id.textContent = LABELS[c.id];
      text.prepend(id);
      li.append(b, text);
      return li;
    }),
  );
  const shown = el("shown");
  if (v.action) {
    shown.hidden = false;
    el("rows").replaceChildren(
      ...describe(v.action).flatMap((r) => {
        const dt = document.createElement("dt");
        dt.textContent = r.label;
        const dd = document.createElement("dd");
        if (r.loud === "loud") dd.className = "loud";
        dd.textContent = r.lines.join("\n");
        return [dt, dd];
      }),
    );
  } else shown.hidden = true;
  el("result").scrollIntoView({ block: "start" });
}

el("v").addEventListener("submit", (e) => {
  e.preventDefault();
  run().catch((err: unknown) => {
    el("result").hidden = false;
    el("summary").className = "verdict bad";
    el("summary").textContent = err instanceof Error ? `The page could not run the check: ${err.message}.` : "The page could not run the check.";
  });
});

