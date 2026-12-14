import "./style.css";
import { artifactUrl, engines, rebuild, upload, type Engine, type Result, type Validation } from "./api";
import { fillForm, focusField, form, hasField, markBad, readForm } from "./form";
import { fieldsFor } from "./rules";

const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector(s) as T;
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

let current: Result | null = null;
let lastFile: File | null = null;

const ENGINE_LABEL: Record<string, string> = {
  layout: "Textebene (Wortpositionen)", docling: "Docling", pypdf: "einfacher PDF-Text", xml: "XML", csv: "CSV",
};

// ---------------------------------------------------------------- busy + errors
async function busy<T>(p: Promise<T>): Promise<T> {
  $("#busy").classList.add("on");
  try { return await p; } finally { $("#busy").classList.remove("on"); }
}
const showError = (msg: string) => ($("#notes").innerHTML = `<li style="color:var(--err)">${esc(msg)}</li>`);

// ---------------------------------------------------------------- upload + engine
const engine = () => (document.querySelector<HTMLInputElement>('input[name="engine"]:checked')?.value || "auto") as Engine;

async function send(file: File) {
  lastFile = file;
  $("#fname").textContent = file.name;
  $("#rerun").classList.toggle("hidden", !/\.(pdf|png|jpe?g)$/i.test(file.name));
  try { show(await busy(upload(file, engine()))); } catch (e) { showError((e as Error).message); }
}

const drop = $("#drop"), fileIn = $<HTMLInputElement>("#file");
drop.onclick = () => fileIn.click();
drop.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") fileIn.click(); };
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
drop.ondragleave = () => drop.classList.remove("over");
drop.ondrop = (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  const f = e.dataTransfer?.files[0];
  if (f) send(f);
};
fileIn.onchange = () => { if (fileIn.files?.[0]) send(fileIn.files[0]); };
$("#rerun").onclick = () => { if (lastFile) send(lastFile); };

engines().then((e) => {
  const docling = document.querySelector<HTMLInputElement>('input[name="engine"][value="docling"]')!;
  if (!e.docling) {
    docling.disabled = true;
    docling.parentElement!.title = "Docling ist in dieser Umgebung nicht installiert (uv sync installiert es).";
  }
  $("#engineinfo").textContent = e.docling
    ? "Automatisch: eingebettetes XML, sonst Textebene, für Scans/Bilder Docling. Docling läuft lokal und ist bei großen Tabellen langsamer."
    : "Docling ist nicht installiert: Scans und Bilder können nicht gelesen werden.";
}).catch(() => {});

$("#blank").onclick = () => show({
  invoice: { currency: "EUR", type_code: "380", payment_means: "58", seller: { country: "DE" }, buyer: { country: "DE" },
    lines: [{ quantity: "1", unit: "C62", vat_category: "S", vat_rate: "19" }] },
  notes: [], validation: null,
});

form.onsubmit = async (e) => {
  e.preventDefault();
  try {
    const r = await busy(rebuild(readForm()));
    show({ ...r, notes: r.notes.length ? r.notes : current?.notes || [], original_validation: current?.original_validation,
      engine: current?.engine, source_text: current?.source_text });
  } catch (err) { showError((err as Error).message); }
};

// ---------------------------------------------------------------- results
function originalBox(o: Validation | null | undefined, id?: string) {
  const box = $("#orig");
  box.classList.toggle("hidden", !o);
  if (!o) return;
  box.innerHTML = `<b>Hochgeladenes XML, unverändert geprüft:</b> ${o.accepted ? "✓ angenommen" : "✗ abgelehnt"}
    · ${esc(o.scenario || "kein Prüfszenario")} · ${o.counts.error} Fehler, ${o.counts.warning} Warnungen
    ${id ? ` · <a target="_blank" href="${artifactUrl(id, "original-report")}">Bericht</a>` : ""}`;
}

function show(r: Result) {
  current = r;
  form.classList.remove("hidden");
  fillForm(r.invoice);
  const notes = [...(r.notes || [])];
  if (r.engine && ENGINE_LABEL[r.engine]) notes.unshift(`Gelesen mit: ${ENGINE_LABEL[r.engine]}.`);
  $("#notes").innerHTML = notes.map((t) => `<li>${esc(t)}</li>`).join("");
  originalBox(r.original_validation, r.id);
  $("#source").textContent = r.source_text || "";
  $("#sourcehint").textContent = r.source_text
    ? (r.engine === "docling" ? "Docling-Markdown, aus dem die Felder gelesen wurden." : "Zeilen der Textebene (Segmente durch | getrennt), aus denen die Felder gelesen wurden.")
    : "Kein Text: die Daten kamen aus XML oder CSV.";

  const v = r.validation;
  $("#out").classList.toggle("hidden", !v);
  $("#empty").classList.toggle("hidden", !!v);
  if (!v || !r.id) { markBad([]); return; }

  const c = v.counts;
  const verdict = $("#verdict");
  verdict.className = "verdict " + (v.accepted ? "ok" : "bad");
  verdict.innerHTML = `<span class="big">${v.accepted ? "✓" : "✗"}</span>
    <div>${v.accepted ? "Gültige XRechnung" : "Nicht gültig"}<small>${esc(v.recommendation)} · ${esc(v.scenario || "")}</small></div>
    <div class="counts"><span class="pill error">${c.error} Fehler</span><span class="pill warning">${c.warning} Warnungen</span>
    <span class="pill information">${c.information} Hinweise</span></div>`;

  const bad: string[] = [];
  $("#msgs").innerHTML = v.messages.length ? v.messages.map((m) => {
    const f = fieldsFor(m).filter(hasField);
    if (m.level === "error") bad.push(...f);
    const fix = f.map((x) => `<button class="link fix" data-f="${esc(x)}">→ Feld ${esc(x)}</button>`).join("");
    return `<li class="${m.level}"><span class="code">${esc(m.code || m.source.toUpperCase())}</span>${esc(m.text.replace(/^\[[^\]]+\]-?\s*/, ""))} ${fix}
      ${m.location ? `<span class="loc">${esc(m.location)}</span>` : ""}</li>`;
  }).join("") : `<li class="information">Keine Meldungen.</li>`;
  markBad(bad);
  $("#msgs").querySelectorAll<HTMLButtonElement>(".fix").forEach((b) => (b.onclick = () => focusField(b.dataset.f!)));

  $<HTMLIFrameElement>("#pdf").src = artifactUrl(r.id, "pdf") + "#view=FitH";
  $<HTMLIFrameElement>("#report").src = artifactUrl(r.id, "report");
  $<HTMLAnchorElement>("#dlxml").href = artifactUrl(r.id, "xml", true);
  $<HTMLAnchorElement>("#dlpdf").href = artifactUrl(r.id, "pdf", true);
  $<HTMLAnchorElement>("#dlrep").href = artifactUrl(r.id, "report");
  fetch(artifactUrl(r.id, "xml")).then((x) => x.text()).then((t) => ($("#xml").textContent = t));
}

document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
  document.querySelectorAll<HTMLElement>("[data-pane]").forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== b.dataset.tab));
}));
