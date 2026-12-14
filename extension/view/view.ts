// In-chat view (MCP App) for the XRechnung tools: both validators' verdicts, findings, the fields to fill in
// (rebuilds through build_xrechnung) and a preview of the generated PDF. Bundled into one HTML file by
// scripts/pack-extension.mjs; Claude Desktop renders it inline under the tool call.
import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import type { Check, Finding, ViewData } from "./data";

declare const __VERSION__: string;
const root = document.getElementById("root")!;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const h = (html: string) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content; };

const app = new App({ name: "XRechnung Validator", version: typeof __VERSION__ === "string" ? __VERSION__ : "dev" });

function applyContext(ctx?: McpUiHostContext) {
  if (!ctx) return;
  if (ctx.theme) { applyDocumentTheme(ctx.theme); document.documentElement.dataset.theme = ctx.theme; }
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}
app.onhostcontextchanged = (ctx) => applyContext(ctx as McpUiHostContext);
app.ontoolinput = () => { root.innerHTML = `<p class="muted"><span class="spin"></span>XRechnung wird erstellt und doppelt geprüft (KoSIT und App) …</p>`; };
app.ontoolresult = (r) => {
  const d = r.structuredContent as ViewData | undefined;
  if (d?.kind) render(d);
  else root.innerHTML = `<p class="muted">${esc((r.content?.find((c) => c.type === "text") as { text?: string } | undefined)?.text || "Kein Ergebnis.")}</p>`;
};

// ---------------------------------------------------------------- rendering
function verdictCard(who: string, v: Check["kosit"], err = "") {
  if (!v) return `<div class="verdict na"><div class="who">${esc(who)}</div><div class="what">nicht gelaufen</div><div class="muted">${esc(err)}</div></div>`;
  const n = v.findings.filter((f) => f.level === "error").length, w = v.findings.filter((f) => f.level === "warning").length;
  return `<div class="verdict ${v.accepted ? "ok" : "bad"}"><div class="who">${esc(who)}</div>
    <div class="what">${v.accepted ? "✓ gültig" : "✗ ungültig"}</div>
    <div class="muted">${n} Fehler, ${w} Warnungen${v.scenario ? " · " + esc(v.scenario) : ""}</div></div>`;
}
const findingLi = (f: Finding) =>
  `<li class="${f.level}"><span class="code">${esc(f.code || f.source)}</span>${esc(f.text.replace(/\s+/g, " "))}</li>`;

function checkBlock(c: Check, many: boolean) {
  const main = c.kosit || c.app;
  const list = main.findings.filter((f) => f.level !== "information");
  return `${many ? `<h3>${esc(c.label)}</h3>` : ""}
    <div class="verdicts">${verdictCard(`KoSIT-Validator (offiziell${c.kositInfo ? ", " + c.kositInfo : ""})`, c.kosit, c.kositError)}${verdictCard("App-Validator (gleiche KoSIT-Regeln)", c.app)}</div>
    ${c.agree === null ? `<p class="agree muted">Ohne KoSIT-Ergebnis ist das App-Ergebnis nicht bestätigt.</p>`
      : c.agree ? `<p class="agree muted">Beide Validatoren stimmen überein.</p>`
      : `<p class="agree no">Die Validatoren weichen ab (KoSIT ist maßgeblich):</p><ul class="findings">${c.differences.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`}
    ${list.length ? `<ul class="findings">${list.map(findingLi).join("")}</ul>` : ""}`;
}

// The fields the form offers, with their EN 16931 business terms (BT); lines and allowances stay as they are.
const FIELDS: [string, [string, string, string][]][] = [
  ["Rechnung", [["number", "Rechnungsnummer", "BT-1"], ["issue_date", "Rechnungsdatum (JJJJ-MM-TT)", "BT-2"], ["due_date", "Fälligkeitsdatum", "BT-9"],
    ["buyer_reference", "Leitweg-ID / Käuferreferenz", "BT-10"], ["order_reference", "Bestellnummer", "BT-13"], ["delivery_date", "Leistungsdatum", "BT-72"],
    ["period_start", "Leistungszeitraum von", "BT-73"], ["period_end", "Leistungszeitraum bis", "BT-74"], ["currency", "Währung", "BT-5"]]],
  ["Verkäufer", [["seller.name", "Name", "BT-27"], ["seller.street", "Straße", "BT-35"], ["seller.postcode", "PLZ", "BT-38"], ["seller.city", "Ort", "BT-37"],
    ["seller.country", "Land", "BT-40"], ["seller.email", "Elektronische Adresse (E-Mail)", "BT-34"], ["seller.vat_id", "USt-IdNr.", "BT-31"],
    ["seller.tax_number", "Steuernummer", "BT-32"], ["seller.contact_name", "Kontakt Name", "BT-41"], ["seller.phone", "Kontakt Telefon", "BT-42"],
    ["seller.contact_email", "Kontakt E-Mail", "BT-43"]]],
  ["Käufer", [["buyer.name", "Name", "BT-44"], ["buyer.street", "Straße", "BT-50"], ["buyer.postcode", "PLZ", "BT-53"], ["buyer.city", "Ort", "BT-52"],
    ["buyer.country", "Land", "BT-55"], ["buyer.email", "Elektronische Adresse (E-Mail)", "BT-49"], ["buyer.vat_id", "USt-IdNr.", "BT-48"]]],
  ["Zahlung", [["iban", "IBAN", "BT-84"], ["bic", "BIC", "BT-86"], ["account_name", "Kontoinhaber", "BT-85"], ["payment_means", "Zahlungsart (58 = SEPA)", "BT-81"],
    ["payment_terms", "Zahlungsbedingungen", "BT-20"], ["prepaid_amount", "Bereits gezahlt", "BT-113"], ["exemption_reason", "Befreiungsgrund", "BT-120"]]],
];
// Which BTs the errors talk about (the KoSIT/XRechnung texts name them, e.g. "[BR-DE-15] ... (BT-10)").
const BT_ALIASES: Record<string, string[]> = {
  "BT-34": ["PEPPOL-EN16931-R020"], "BT-49": ["PEPPOL-EN16931-R010"], "BT-10": ["BR-DE-15"], "BT-84": ["BR-DE-19", "BR-DE-23", "BR-50"],
  "BT-41": ["BR-DE-5"], "BT-42": ["BR-DE-6"], "BT-43": ["BR-DE-7"], "BT-31": ["BR-S-02"], "BT-1": ["BR-02"], "BT-2": ["BR-03"],
};
function hotFields(c?: Check): Set<string> {
  const text = (c ? (c.kosit || c.app).findings.filter((f) => f.level === "error").map((f) => `${f.code} ${f.text}`).join(" ") : "");
  const hot = new Set<string>();
  for (const [, fs] of FIELDS) for (const [, , bt] of fs)
    if (new RegExp(`\\b${bt}\\b`).test(text) || (BT_ALIASES[bt] || []).some((a) => new RegExp(`\\b${a}\\b`).test(text))) hot.add(bt);
  return hot;
}

const get = (inv: Record<string, unknown>, k: string) => {
  const [a, b] = k.split(".");
  const v = b ? (inv[a] as Record<string, unknown> | undefined)?.[b] : inv[a];
  return v == null ? "" : String(v);
};

function formBlock(d: ViewData, rejected: boolean) {
  const inv = d.invoice!;
  const hot = hotFields(d.checks?.[d.checks.length - 1]);
  const field = ([k, label, bt]: [string, string, string]) =>
    `<div class="${hot.has(bt) ? "hot" : ""}"><label>${esc(label)}<span class="bt">${bt}</span><input name="${k}" value="${esc(get(inv, k))}"></label></div>`;
  const hotList = FIELDS.flatMap(([, fs]) => fs).filter(([, , bt]) => hot.has(bt));
  return `<details id="fields" ${rejected ? "open" : ""}><summary>${rejected ? "Fehlende Angaben ergänzen" : "Rechnungsdaten bearbeiten"}</summary><div class="body">
    ${hotList.length ? `<p class="muted">Rot markiert: Felder, die in den Fehlern genannt werden.</p>` : ""}
    <div id="form">${FIELDS.map(([g, fs]) => `<h3>${g}</h3><div class="grid">${fs.map(field).join("")}</div>`).join("")}
    <p class="muted">Positionen und Nachlässe bleiben unverändert (${(inv.lines as unknown[] | undefined)?.length ?? 0} Positionen); Claude kann sie im Chat ändern.</p>
    <div class="actions"><button class="primary" type="button" id="rebuild">Neu erstellen und prüfen</button><span id="busy" class="muted"></span></div></div>
  </div></details>`;
}

function render(d: ViewData) {
  const last = d.checks?.[d.checks.length - 1];
  const rejected = !!last && !(last.kosit || last.app).accepted;
  let html = `<h2>${esc(d.title)}</h2>`;
  if (d.message) html += `<div class="note">${esc(d.message)}</div>`;
  if ((d.kind === "folder" || d.kind === "overview") && d.rows) {
    const st = (v: string) => (v === "gültig" ? "ok" : v === "ungültig" ? "bad" : "");
    html += d.rows.length ? `<table class="rows"><thead><tr><th>Datei</th><th>Nr.</th><th>Verkäufer</th><th>KoSIT</th><th>App</th><th>Fehler</th><th>Zahlbetrag</th>${d.kind === "folder" ? "<th>Hinweis</th>" : ""}</tr></thead><tbody>${d.rows.map((r, i) =>
      `<tr${r.xml ? ` class="open" data-i="${i}" tabindex="0" title="Öffnen"` : ""}><td>${esc(r.file)}</td><td>${esc(r.number)}</td><td>${esc(r.seller)}</td>
       <td class="${st(r.kosit)}">${esc(r.kosit)}</td><td class="${st(r.app)}">${esc(r.app)}${r.agree === "NEIN" ? " ≠" : ""}</td>
       <td>${esc(r.errors)}</td><td>${esc(r.payable)}</td>${d.kind === "folder" ? `<td class="muted">${esc(r.hint)}</td>` : ""}</tr>`).join("")}</tbody></table>` : "";
  }
  for (const c of d.checks || []) html += checkBlock(c, (d.checks || []).length > 1);
  if (d.totals) {
    const t = d.totals, n = (x: string) => Number(x).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    html += `<h3>Beträge</h3><div class="totals"><span>Netto <b>${n(t.net)}</b></span><span>USt <b>${n(t.vat)}</b></span><span>Brutto <b>${n(t.gross)}</b></span>${
      Number(t.prepaid) ? `<span>Bereits gezahlt <b>${n(t.prepaid)}</b></span>` : ""}<span>Zahlbetrag <b>${n(t.payable)} ${esc(t.currency)}</b></span></div>`;
  }
  if (d.invoice && d.xml) html += formBlock(d, rejected);
  if (d.pdf) html += `<details id="preview"><summary>PDF-Vorschau</summary><div class="body"><div id="pdf" class="muted">Wird geladen …</div></div></details>`;
  if (d.notes?.length) html += `<details><summary>Hinweise zur Umwandlung</summary><div class="body"><ul>${d.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div></details>`;
  if (d.files?.length) html += `<details><summary>Dateien</summary><div class="body"><ul class="files mono">${d.files.map((f) => `<li>${esc(f)}</li>`).join("")}</ul></div></details>`;
  html += `<div class="actions"><button type="button" id="overview">Übersicht</button><button type="button" id="browser">Im Browser öffnen</button><span id="nav" class="muted"></span></div>`;
  root.replaceChildren(h(html));

  for (const tr of Array.from(document.querySelectorAll<HTMLElement>("tr.open"))) {
    const go = () => void show("show_xrechnung", { xml: d.rows![Number(tr.dataset.i)].xml });
    tr.onclick = go;
    tr.onkeydown = (e) => { if (e.key === "Enter") go(); };
  }
  document.getElementById("overview")!.onclick = () => void show("open_xrechnung_overview", {});
  document.getElementById("browser")!.onclick = () => void show("open_xrechnung_overview", { browser: true }, d);

  // no <form>: the host's sandbox may not allow form submission
  const form = document.getElementById("form");
  if (form) {
    document.getElementById("rebuild")!.onclick = () => void rebuild(d, form);
    form.onkeydown = (e) => { if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") void rebuild(d, form); };
  }
  const preview = document.getElementById("preview") as HTMLDetailsElement | null;
  if (preview) preview.ontoggle = () => { if (preview.open && !preview.dataset.done) { preview.dataset.done = "1"; void showPdf(d.pdf!); } };
}

// ---------------------------------------------------------------- actions
async function rebuild(d: ViewData, form: HTMLElement) {
  const inv = structuredClone(d.invoice!) as Record<string, unknown>;
  for (const el of Array.from(form.querySelectorAll("input"))) {
    if (!el.name) continue;
    const [a, b] = el.name.split(".");
    if (b) ((inv[a] ??= {}) as Record<string, string>)[b] = el.value.trim();
    else inv[a] = el.value.trim();
  }
  const btn = document.getElementById("rebuild") as HTMLButtonElement, busy = document.getElementById("busy")!;
  btn.disabled = true;
  busy.innerHTML = `<span class="spin"></span>Wird erstellt und doppelt geprüft …`;
  try {
    const r = await app.callServerTool({ name: "build_xrechnung", arguments: { invoice: inv, file: d.xml } });
    const nd = r.structuredContent as ViewData | undefined;
    if (r.isError || !nd?.kind) throw new Error((r.content?.find((c) => c.type === "text") as { text?: string } | undefined)?.text || "Fehler");
    render(nd);
    // let Claude know what the user changed in the view, so the conversation continues from the new state
    const c = nd.checks?.[0];
    const verdict = c ? (c.kosit ? (c.kosit.accepted ? "KoSIT: valid" : "KoSIT: invalid") : "KoSIT: not run") + `, app: ${c.app.accepted ? "valid" : "invalid"}` : "";
    const errs = c ? (c.kosit || c.app).findings.filter((f) => f.level === "error").map((f) => `${f.code}: ${f.text}`) : [];
    await app.updateModelContext({ content: [{ type: "text", text:
      `The user edited the invoice fields in the XRechnung view and rebuilt ${nd.xml} (updated in place). ${verdict}.` +
      (errs.length ? `\nRemaining errors:\n${errs.map((e) => "- " + e).join("\n")}` : "") }] }).catch(() => undefined);
  } catch (e) {
    btn.disabled = false;
    busy.textContent = (e as Error).message.slice(0, 400);
  }
}

// another invoice or the overview, from the server; keep: stay on the current view (e.g. after opening the browser)
async function show(name: string, args: Record<string, unknown>, keep?: ViewData) {
  const nav = document.getElementById("nav");
  if (nav) nav.innerHTML = `<span class="spin"></span>`;
  try {
    const r = await app.callServerTool({ name, arguments: args });
    const nd = r.structuredContent as ViewData | undefined;
    if (r.isError || !nd?.kind) throw new Error((r.content?.find((c) => c.type === "text") as { text?: string } | undefined)?.text || "Fehler");
    if (keep) { render(keep); document.getElementById("nav")!.textContent = "Im Browser geöffnet."; } else render(nd);
  } catch (e) { if (nav) nav.textContent = (e as Error).message.slice(0, 300); }
}

async function showPdf(file: string) {
  const box = document.getElementById("pdf")!;
  try {
    const r = await app.callServerTool({ name: "read_invoice_pdf", arguments: { path: file } });
    const b64 = (r.structuredContent as { base64?: string } | undefined)?.base64;
    if (r.isError || !b64) throw new Error("Die PDF-Datei konnte nicht gelesen werden.");
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const pdfjs = await loadPdfjs();
    const doc = await pdfjs.getDocument({ data: bytes, useSystemFonts: true }).promise;
    box.textContent = "";
    for (let i = 1; i <= Math.min(doc.numPages, 10); i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: Math.min(2, (box.clientWidth || 600) * devicePixelRatio / page.getViewport({ scale: 1 }).width) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
      box.appendChild(canvas);
      await page.render({ canvas, viewport: vp }).promise;
    }
    if (doc.numPages > 10) box.appendChild(h(`<p class="muted">Seiten 1–10 von ${doc.numPages}</p>`));
  } catch (e) { box.textContent = (e as Error).message; }
}

// pdf.js runs its worker code on the main thread (no worker files can be loaded from the sandboxed frame).
async function loadPdfjs() {
  // @ts-expect-error pdf.js ships no types for the worker module
  const worker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
  return import("pdfjs-dist/legacy/build/pdf.mjs");
}

app.connect().then(() => applyContext(app.getHostContext())).catch((e) => {
  root.innerHTML = `<p class="muted">Verbindung zu Claude fehlgeschlagen: ${esc((e as Error).message)}</p>`;
});
