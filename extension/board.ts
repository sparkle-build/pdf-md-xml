// Uebersicht.html: a self-contained local page listing every invoice the extension has handled (like a board you
// open from the chat). Plain HTML with a little script for search and the status filter; links are file:// links.
import { pathToFileURL } from "node:url";
import path from "node:path";
import type { Entry } from "./store";
import { DATA, REPORT_APP, REPORT_KOSIT, entryDir } from "./store";
import { FIELDS } from "./view/fields";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const link = (file: string, label: string) => `<a href="${esc(pathToFileURL(file).href)}">${esc(label)}</a>`;
const cls = (v: string) => (v === "gültig" ? "ok" : v === "ungültig" ? "bad" : "na");
const money = (x: string, cur: string) => (x ? `${Number(x).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${esc(cur)}` : "");

const get = (inv: Record<string, unknown>, k: string) => {
  const [a, b] = k.split(".");
  const v = b ? (inv[a] as Record<string, unknown> | undefined)?.[b] : inv[a];
  return v == null ? "" : String(v);
};
const input = (inv: Record<string, unknown>, k: string, label: string, bt: string, hot: boolean) =>
  `<label class="${hot ? "hot" : ""}">${esc(label)} <span class="bt">${bt}</span><input name="${esc(k)}" value="${esc(get(inv, k))}"></label>`;

// The fields to fill in: in the live page (token set) as inputs, in the saved file as a list.
function fieldsBlock(e: Entry, token?: string) {
  const inv = e.view.invoice, missing = e.missing || [];
  if (!inv) return "";
  if (!token) return missing.length ? `<p><b>Fehlende Angaben:</b> ${missing.map((m) => `${esc(m.label)} (${m.bt})`).join(", ")}</p>
<p class="muted">Zum Ausfüllen die Übersicht aus Claude öffnen (Band: „Übersicht“, oder „Im Browser öffnen“): dann hat diese Seite Eingabefelder. Oder die Werte im Chat nennen.</p>` : "";
  const hot = new Set(missing.map((m) => m.key));
  const rest = FIELDS.map(([g, fs]) => `<h4>${esc(g)}</h4><div class="grid">${fs.filter(([k]) => !hot.has(k)).map(([k, l, bt]) => input(inv, k, l, bt, false)).join("")}</div>`).join("");
  return `<div class="form" data-xml="${esc(e.xml)}">
${missing.length ? `<p><b>Fehlende Angaben</b></p><div class="grid">${missing.map((m) => input(inv, m.key, m.label, m.bt, true)).join("")}</div>` : ""}
<details><summary>${missing.length ? "Weitere Felder" : "Rechnungsdaten bearbeiten"}</summary>${rest}</details>
<div class="actions"><button type="button" class="save">Speichern und prüfen</button><span class="status muted"></span></div></div>`;
}

export function boardHtml(list: Entry[], now: Date, version: string, token?: string): string {
  const valid = list.filter((e) => e.kosit === "gültig").length;
  const rows = list.map((e) => {
    const dir = entryDir(e.xml), checks = e.view.checks || [], last = checks[checks.length - 1];
    const findings = last ? (last.kosit || last.app).findings.filter((f) => f.level !== "information") : [];
    const open = e.kosit !== "gültig" && (findings.length > 0 || (e.missing || []).length > 0);
    const files = [
      link(e.xml, path.basename(e.xml)),
      ...(e.view.pdf ? [link(e.view.pdf, path.basename(e.view.pdf))] : []),
      ...(e.source !== e.xml ? [link(e.source, "Original: " + path.basename(e.source))] : []),
      link(path.join(dir, REPORT_KOSIT), "Prüfbericht KoSIT"),
      link(path.join(dir, REPORT_APP), "Prüfbericht App"),
      ...(e.view.invoice ? [link(path.join(dir, DATA), "Rechnungsdaten")] : []),
    ];
    const search = [e.xml, e.source, e.number, e.seller, e.buyer].join(" ").toLowerCase();
    return `<tbody class="row${open ? " open" : ""}" data-status="${cls(e.kosit)}" data-search="${esc(search)}">
<tr class="main" tabindex="0"><td><span class="dot ${cls(e.kosit)}"></span>${esc(path.basename(e.source))}<div class="muted">${esc(path.dirname(e.source))}</div></td>
<td>${esc(e.number)}</td><td>${esc(e.seller)}</td><td>${esc(e.buyer)}</td><td>${esc(e.date)}</td><td class="num">${money(e.payable, e.currency)}</td>
<td class="${cls(e.kosit)}">${esc(e.kosit)}</td><td class="${cls(e.app)}">${esc(e.app)}${last && last.agree === false ? " ≠" : ""}</td>
<td class="num">${e.errors || ""}${(e.missing || []).length ? `<div class="muted">${e.missing!.length} fehlen</div>` : ""}</td><td class="muted">${esc(new Date(e.updated).toLocaleString("de-DE"))}</td></tr>
<tr class="more"><td colspan="10"><div class="files">${files.join("")}</div>${findings.length ? `<ul class="findings">${findings.map((f) =>
      `<li class="${f.level}"><b>${esc(f.code || f.source)}</b> ${esc(f.text)}</li>`).join("")}</ul>` : `<p class="muted">Keine Fehler oder Warnungen.</p>`}
${fieldsBlock(e, token)}</td></tr></tbody>`;
  }).join("\n");
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>XRechnung-Übersicht</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1d1d1f;--mut:#6e6e73;--line:#e3e3e8;--ok:#1a7f37;--bad:#c62828;--hl:#f5f5f7}
@media(prefers-color-scheme:dark){:root{--bg:#1c1c1e;--fg:#f2f2f7;--mut:#a1a1a6;--line:#38383a;--ok:#4ac26b;--bad:#ff6b6b;--hl:#2c2c2e}}
body{margin:0;font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--fg)}
header{padding:20px 24px 8px}h1{font-size:20px;margin:0 0 4px}.muted{color:var(--mut);font-size:12px}
.bar{display:flex;gap:8px;padding:8px 24px 12px;flex-wrap:wrap}input,select{font:inherit;padding:6px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg)}
input{flex:1;min-width:200px}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;color:var(--mut);font-weight:600;position:sticky;top:0;background:var(--bg)}.num{text-align:right;white-space:nowrap}
tr.main{cursor:pointer}tr.main:hover{background:var(--hl)}tr.more{display:none}tbody.open tr.more{display:table-row}tbody.open tr.main{background:var(--hl)}
.ok{color:var(--ok)}.bad{color:var(--bad)}.na{color:var(--mut)}.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:8px;background:currentColor}
.dot.ok{color:var(--ok)}.dot.bad{color:var(--bad)}.dot.na{color:var(--mut)}
.files{display:flex;gap:14px;flex-wrap:wrap;margin:4px 0 8px}a{color:inherit}.findings{margin:0;padding-left:18px}.findings li{margin:3px 0}
.findings .error b{color:var(--bad)}main{padding:0 14px 24px}.empty{padding:24px}
.form{margin:10px 0 4px;padding:12px;border:1px solid var(--line);border-radius:10px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px 14px;margin:6px 0}
.form label{display:flex;flex-direction:column;font-size:12px;color:var(--mut);gap:3px}.form label input{min-width:0;font-size:14px}.form label.hot{color:var(--bad)}.form label.hot input{border-color:var(--bad)}
.bt{font-size:10px;opacity:.7}h4{margin:10px 0 2px;font-size:12px;color:var(--mut)}.actions{display:flex;gap:10px;align-items:center;margin-top:10px}
button{font:inherit;padding:6px 14px;border-radius:8px;border:1px solid var(--fg);background:var(--fg);color:var(--bg);cursor:pointer}button:disabled{opacity:.5}
</style></head><body>
<header><h1>XRechnung-Übersicht</h1>${token ? "" : `<div class="muted">Gespeicherte Fassung, nur zum Lesen. Mit Eingabefeldern: aus Claude öffnen.</div>`}<div class="muted">${list.length} Rechnung(en), ${valid} gültig laut KoSIT · Stand ${esc(now.toLocaleString("de-DE"))} · XRechnung Validator ${esc(version)}</div></header>
<div class="bar"><input id="q" type="search" placeholder="Suchen: Datei, Rechnungsnummer, Verkäufer, Käufer"><select id="s"><option value="">Alle</option><option value="ok">Gültig</option><option value="bad">Ungültig</option><option value="na">Nicht geprüft</option></select></div>
<main>${list.length ? `<table><thead><tr><th>Datei</th><th>Nr.</th><th>Verkäufer</th><th>Käufer</th><th>Datum</th><th class="num">Zahlbetrag</th><th>KoSIT</th><th>App</th><th class="num">Fehler</th><th>Geändert</th></tr></thead>
${rows}</table>` : `<p class="empty muted">Noch keine Rechnungen. Im Chat zum Beispiel „/xrechnung ~/Rechnungen/Rechnung.pdf“ eingeben.</p>`}</main>
<script>
const q=document.getElementById("q"),s=document.getElementById("s");
function f(){const t=q.value.toLowerCase();for(const b of document.querySelectorAll("tbody.row"))b.hidden=!(b.dataset.search.includes(t)&&(!s.value||b.dataset.status===s.value))}
q.oninput=f;s.onchange=f;
for(const r of document.querySelectorAll("tr.main")){const t=()=>r.parentElement.classList.toggle("open");r.onclick=t;r.onkeydown=e=>{if(e.key==="Enter")t()}}
for(const f of document.querySelectorAll(".form")){const b=f.querySelector(".save"),st=f.querySelector(".status");if(!b)continue;
const go=async()=>{const fields={};for(const i of f.querySelectorAll("input"))if(i.value!==i.defaultValue)fields[i.name]=i.value;
if(!Object.keys(fields).length){st.textContent="Nichts geändert.";return}
b.disabled=true;st.textContent="Wird erstellt und von beiden Validatoren geprüft …";
try{const r=await fetch("/api/save"+location.search,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({xml:f.dataset.xml,fields})});
const j=await r.json();if(!r.ok)throw new Error(j.error||r.status);st.textContent="KoSIT: "+j.kosit+", App: "+j.app+(j.errors?", "+j.errors+" Fehler":"");setTimeout(()=>location.reload(),900)}
catch(e){b.disabled=false;st.textContent="Fehler: "+e.message}};
b.onclick=go;f.onkeydown=e=>{if(e.key==="Enter"&&e.target.tagName==="INPUT")go()}}
</script></body></html>
`;
}
