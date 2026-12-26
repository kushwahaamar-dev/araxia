// Page pieces that are written once and used in several places.
export const COPIES = [
  { id: "white", name: "White", who: "the agent's copy", title: "White copy. The agent carries this one." },
  { id: "canary", name: "Canary", who: "the shop's copy", title: "Canary copy. The shop's till keeps this one." },
  { id: "pink", name: "Pink", who: "your copy", title: "Pink copy. This one is yours." },
  { id: "gold", name: "Goldenrod", who: "the receipt", title: "Goldenrod copy. The receipt anyone can check later." },
];

const SAMPLE = {
  payee: "Maple Power",
  amount: "42.00",
  currency: "USD",
  memo: "Electric bill, account 3381, December",
  asked: "Set when you start",
  until: "A minute later",
  nonce: "Printed when you start",
};

const box = (cls, label, key, extra = "") => `
        <div class="box ${cls}" data-box="${key}"><span class="label">${label}${extra}</span><span class="value" data-f="${key}">${SAMPLE[key]}</span></div>`;

function sheet(copy, first) {
  const carbon = first ? "" : " carbon";
  const sign = `<div class="box sign wide" data-box="sign"><span class="label">Approved by fingerprint</span><span class="guide"></span><svg class="mark" viewBox="0 0 300 100" preserveAspectRatio="xMidYMid meet" aria-hidden="true" data-mark></svg><span class="mark-id" data-f="markid"></span></div>`;
  return `
    <article class="sheet sheet-${copy.id}${carbon}" id="sheet-${copy.id}" data-sheet="${copy.id}" aria-labelledby="t-${copy.id}">
      <div class="stub" aria-hidden="true"></div>
      <header class="sheet-head"><h2 id="t-${copy.id}">Payment approval</h2><p class="serial">No. <span data-f="serial">......</span></p></header>
      <p class="holder">${copy.title}</p>
      <div class="form-grid">${box("loud wide", "Pay to", "payee")}${box("loud", "Amount", "amount")}${box("loud", "Currency", "currency")}${box("wide", "For", "memo")}${box("time", "Asked at", "asked")}${box("time", "Valid until", "until", ' <span data-f="left"></span>')}${box("quiet wide", "Single-use number", "nonce")}
        ${sign}
      </div>
    </article>`;
}

export const sheets = () => COPIES.map((c, i) => sheet(c, i === 0)).join("");

export const tabs = () =>
  COPIES.map((c, i) => `<button type="button" class="tab-${c.id}" data-tab="${c.id}" aria-pressed="${i === 0}">${c.name}<small>${c.who}</small></button>`).join("\n        ");

/** Where the site lives, for the link picture. A copy hosted elsewhere sets ARAXIA_SITE_URL when it builds. */
const SITE = process.env.ARAXIA_SITE_URL ?? "https://tryaraxia.vercel.app";
export const install = "npx -y https://github.com/kushwahaamar-dev/araxia/releases/latest/download/araxia.tgz setup";

export const css = `<link rel="icon" href="/icon.svg" type="image/svg+xml">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Araxia">
<meta property="og:image" content="${SITE}/card.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="A payment form with a signature drawn from a fingerprint approval, stamped Refused because the amount was changed.">
<meta name="twitter:card" content="summary_large_image">
<link rel="stylesheet" href="/fonts.css">
<link rel="stylesheet" href="/form.css">
<link rel="stylesheet" href="/press.css">
<link rel="stylesheet" href="/site.css">`;

export const top = `<a class="skip" href="#main">Skip to the content</a>
<header class="top">
  <a class="brand" href="/">Araxia</a>
  <nav aria-label="Pages">
    <a href="/#install">Install</a>
    <a href="/verify">Verify<span class="more"> a receipt</span></a>
    <a href="/spec">Format</a>
    <a href="/band">Wristband</a>
    <a href="https://github.com/kushwahaamar-dev/araxia">Source</a>
  </nav>
</header>`;

export const foot = `<footer class="foot">
  <p>Araxia is open source under the MIT license.</p>
</footer>`;

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The recorded run as plain HTML, for visitors without scripts or passkeys. */
export function recordedSection(rec, words) {
  const order = ["amount", "payee", "other", "real", "twice", "late"];
  const rows = order
    .map((k) => {
      const a = rec.answers[k];
      if (!a) return "";
      const said = a.outcome === "paid" ? "Paid. The till carried out the order once." : `Refused. ${words.verdicts[a.failed.id] ?? a.failed.sentence}`;
      const check = a.failed ? words.checks[a.failed.id] ?? a.failed.id : "none";
      return `<tr><th scope="row">${esc(words.attempts[k])}</th><td>${esc(said)}</td><td>${esc(check)}</td></tr>`;
    })
    .join("");
  return `<section class="recorded" id="recorded" aria-labelledby="h-rec">
    <h2 id="h-rec">A recorded run</h2>
    <p>Recorded on ${esc(rec.recordedAt)}. ${esc(rec.how)} It is a recording and not your fingerprint. The answers are the till's own, copied down as they came. The order was a payment of 42.00 USD to ${esc(rec.action.payee)}.</p>
    <table><thead><tr><th scope="col">What the agent tried</th><th scope="col">The till said</th><th scope="col">Failed check</th></tr></thead><tbody>${rows}</tbody></table>
  </section>`;
}

/** One entry per vector file: its name, what it tests, the result, and links to download it or open it in the verifier. */
export function vectorsTable(vectors) {
  const items = vectors
    .map((v) => {
      const result = v.expect.ok ? "Accepted" : `Rejected on ${v.expect.fails.join(", ")}`;
      const open = Buffer.from(JSON.stringify(v.file)).toString("base64url");
      return `<li><code>${esc(v.name)}</code><span class="what">${esc(v.description)}</span><span class="outcome">${esc(result)}</span><span class="links"><a href="/vectors/${v.dir}/${v.name}.json" download>Download<span class="visually-hidden"> ${esc(v.name)}</span></a><a href="/verify#${open}">Open in the verifier<span class="visually-hidden">: ${esc(v.name)}</span></a></span></li>`;
    })
    .join("");
  return `<ul class="vec">${items}</ul>
  <p><a href="/vectors/canonical.json" download>Download the RFC 8785 examples</a>, used to test the canonical form.</p>`;
}

/** The other wearers' trade-off as a table, for visitors without scripts and for the table view. */
export function limitsTable(limits) {
  const rows = limits
    .map(([limit, refused, alarms, wait]) => `<tr><th scope="row">${limit}</th><td>${(refused * 100).toFixed(2)}%</td><td>${alarms.toFixed(1)}</td><td>${wait.toFixed(1)}</td></tr>`)
    .join("");
  return `<table><thead><tr><th scope="col">Limit (s)</th><th scope="col">Worn time refused</th><th scope="col">Alarms per hour</th><th scope="col">Mean wait after removal (s)</th></tr></thead><tbody>${rows}</tbody></table>`;
}
