import "./style.css";
import { engines, kositCheck, rebuild, upload, type Engine, type KositState, type Result, type Validation } from "./api";
import { fillForm, focusField, form, hasField, markBad, readForm } from "./form";
import { fieldsFor } from "./rules";

const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector(s) as T;
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

let current: Result | null = null;
let lastFile: File | null = null;

const ENGINE_LABEL: Record<string, string> = {
  layout: "Textebene (Wortpositionen)", docling: "Granite-Docling (WebGPU)", xml: "XML", csv: "CSV", tsv: "CSV", txt: "Text", md: "Markdown",
};

// ---------------------------------------------------------------- busy + errors
const progress = (msg: string) => ($("#busy").textContent = msg);
async function busy<T>(p: Promise<T>): Promise<T> {
  progress("Wird verarbeitet …");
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
  try { show(await busy(upload(file, engine(), progress))); } catch (e) { showError((e as Error).message); console.error(e); }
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
    docling.parentElement!.title = e.reason;
  }
  $("#engineinfo").textContent = e.docling
    ? "Automatisch: eingebettetes XML, sonst Textebene, für Scans/Bilder Granite-Docling auf der GPU (WebGPU). " +
      "Beim ersten Einsatz lädt Docling das Modell (ca. 500 MB) einmalig herunter; es ist langsamer und ungenauer als die Textebene."
    : `Docling (WebGPU) ist hier nicht verfügbar: ${e.reason} Scans und Bilder können nicht gelesen werden; PDFs mit Text, XML und CSV schon.`;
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
function verdictBox(el: HTMLElement, v: Validation) {
  const c = v.counts;
  el.className = "verdict " + (v.accepted ? "ok" : "bad");
  el.innerHTML = `<span class="big">${v.accepted ? "✓" : "✗"}</span>
    <div>${v.accepted ? "Gültige XRechnung" : "Nicht gültig"}<small>${esc(v.recommendation)} · ${esc(v.scenario || "")}</small></div>
    <div class="counts"><span class="pill error">${c.error} Fehler</span><span class="pill warning">${c.warning} Warnungen</span>
    <span class="pill information">${c.information} Hinweise</span></div>`;
}

// Every check also goes to the official KoSIT validator (Java) when the page was served with it (extension, dev).
let kositRun = 0;
async function runKosit(r: Result) {
  const run = ++kositRun;
  const box = $("#verdict-kosit"), agree = $("#agree"), dl = $<HTMLAnchorElement>("#dlrepk");
  box.className = "verdict pending";
  box.textContent = "Offizieller KoSIT-Validator prüft … (beim ersten Mal startet Java, ca. 10 s)";
  agree.classList.add("hidden");
  dl.classList.add("hidden");
  $<HTMLIFrameElement>("#report-kosit").removeAttribute("src");
  $("#reportk-hint").textContent = "";
  const k: KositState = await kositCheck(r.files!.xmlText, r.validation!);
  if (run !== kositRun) return;
  if (!k.available || !k.validation) {
    box.className = "verdict na";
    box.textContent = `Nicht geprüft: ${k.error}`;
    agree.className = "agree bad";
    agree.textContent = "Nur der App-Validator hat geprüft: das Ergebnis ist nicht vom offiziellen KoSIT-Validator bestätigt.";
    $("#reportk-hint").textContent = k.error || "";
  } else {
    verdictBox(box, k.validation);
    box.querySelector("small")!.append(` · ${k.info || ""}`);
    const c = k.comparison!;
    agree.className = "agree " + (c.agree ? "ok" : "bad");
    agree.innerHTML = c.agree ? "✓ Beide Validatoren kommen zum selben Ergebnis (Urteil und Regelverstöße)."
      : `✗ Die Validatoren weichen ab. Maßgeblich ist der offizielle KoSIT-Validator.<ul>${c.differences.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>`;
    if (k.report) {
      $<HTMLIFrameElement>("#report-kosit").src = k.report;
      Object.assign(dl, { href: k.report, download: `${r.files!.name}.pruefbericht-kosit.html` });
      dl.classList.remove("hidden");
    }
  }
  agree.classList.remove("hidden");
  // the uploaded XML as received, too
  if (r.original_validation && r.files?.originalXmlText) {
    const o = await kositCheck(r.files.originalXmlText, r.original_validation);
    if (run !== kositRun) return;
    $("#orig").insertAdjacentHTML("beforeend", o.available && o.validation
      ? `<br><b>KoSIT-Validator (Java):</b> ${o.validation.accepted ? "✓ angenommen" : "✗ abgelehnt"} · ${o.validation.counts.error} Fehler, ` +
        `${o.validation.counts.warning} Warnungen · ${o.comparison!.agree ? "gleiches Ergebnis wie die App" : "<b>weicht von der App ab</b>"}` +
        (o.report ? ` · <a target="_blank" href="${o.report}">Bericht</a>` : "")
      : `<br><b>KoSIT-Validator (Java):</b> nicht geprüft`);
  }
}

function originalBox(o: Validation | null | undefined, report?: string) {
  const box = $("#orig");
  box.classList.toggle("hidden", !o);
  if (!o) return;
  box.innerHTML = `<b>Hochgeladenes XML, unverändert geprüft:</b> ${o.accepted ? "✓ angenommen" : "✗ abgelehnt"}
    · ${esc(o.scenario || "kein Prüfszenario")} · ${o.counts.error} Fehler, ${o.counts.warning} Warnungen
    ${report ? ` · <a target="_blank" href="${report}">Bericht</a>` : ""}`;
}

function show(r: Result) {
  current = r;
  form.classList.remove("hidden");
  fillForm(r.invoice);
  const notes = [...(r.notes || [])];
  if (r.engine && ENGINE_LABEL[r.engine]) notes.unshift(`Gelesen mit: ${ENGINE_LABEL[r.engine]}.`);
  $("#notes").innerHTML = notes.map((t) => `<li>${esc(t)}</li>`).join("");
  originalBox(r.original_validation, r.files?.originalReport);
  $("#source").textContent = r.source_text || "";
  $("#sourcehint").textContent = r.source_text
    ? (r.engine === "docling" ? "Markdown von Granite-Docling, aus dem die Felder gelesen wurden." : "Zeilen der Textebene (Segmente durch | getrennt), aus denen die Felder gelesen wurden.")
    : "Kein Text: die Daten kamen aus XML oder CSV.";

  const v = r.validation;
  $("#out").classList.toggle("hidden", !v);
  $("#empty").classList.toggle("hidden", !!v);
  if (!v || !r.files) { markBad([]); return; }

  verdictBox($("#verdict"), v);
  runKosit(r);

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

  const f = r.files;
  $<HTMLIFrameElement>("#pdf").src = f.pdf + "#view=FitH";
  $<HTMLIFrameElement>("#report").src = f.report;
  const dl = (sel: string, href: string, name: string) => Object.assign($<HTMLAnchorElement>(sel), { href, download: name });
  dl("#dlxml", f.xml, `${f.name}.xrechnung.xml`);
  dl("#dlpdf", f.pdf, `${f.name}.pdf`);
  dl("#dlrep", f.report, `${f.name}.pruefbericht.html`);
  $("#xml").textContent = f.xmlText;
}

document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
  document.querySelectorAll<HTMLElement>("[data-pane]").forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== b.dataset.tab));
}));
