// The editable invoice form: fill from / read into the API's invoice JSON, line and allowance tables, totals.
import type { Allowance, Invoice, Line } from "./api";

const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector(s) as T;
export const form = $<HTMLFormElement>("#form");
const linesEl = $("#lines");
const allowEl = $("#allowances");
const CATS = ["S", "Z", "E", "AE", "K", "G", "O"];

const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null;

function setVal(name: string, v: unknown) {
  const el = field(name);
  if (el) el.value = v == null ? "" : String(v);
}

export function fillForm(inv: Invoice) {
  for (const [k, v] of Object.entries(inv)) if (typeof v !== "object") setVal(k, v);
  for (const p of ["seller", "buyer"] as const)
    for (const [k, v] of Object.entries(inv[p] || {})) setVal(`${p}.${k}`, v);
  allowEl.innerHTML = "";
  (inv.allowances || []).forEach(addAllowance);
  linesEl.innerHTML = "";
  (inv.lines || []).forEach(addLine);
  if (!(inv.lines || []).length) addLine({});
  updateTotals();
}

function row(html: string, data: Record<string, string>, extra?: (tr: HTMLTableRowElement) => void) {
  const tr = document.createElement("tr");
  tr.innerHTML = html + `<td><button type="button" class="link" title="Entfernen">×</button></td>`;
  tr.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-k]").forEach((i) => (i.value = data[i.dataset.k!] ?? ""));
  tr.querySelector("button")!.onclick = () => { tr.remove(); updateTotals(); };
  tr.oninput = updateTotals;
  extra?.(tr);
  return tr;
}

const catSelect = `<select data-k="vat_category">${CATS.map((c) => `<option>${c}</option>`).join("")}</select>`;

export function addLine(l: Partial<Line>) {
  const d = { quantity: "1", unit: "C62", vat_category: "S", vat_rate: "19", ...l } as Record<string, string>;
  linesEl.appendChild(row(
    `<td><input data-k="name"></td><td><input data-k="quantity" inputmode="decimal"></td>
     <td><input data-k="unit" title="UN/ECE Rec 20: C62 Stück, HUR Stunde, DAY Tag, MTK m², LS pauschal"></td>
     <td><input data-k="unit_price" inputmode="decimal"></td><td>${catSelect}</td>
     <td><input data-k="vat_rate" inputmode="decimal"></td>`, d));
}

export function addAllowance(a: Partial<Allowance>) {
  const d = { charge: "", vat_category: "S", vat_rate: "19", ...a } as Record<string, string>;
  allowEl.appendChild(row(
    `<td><select data-k="charge"><option value="">Nachlass</option><option value="true">Zuschlag</option></select></td>
     <td><input data-k="reason"></td><td><input data-k="amount" inputmode="decimal"></td><td>${catSelect}</td>
     <td><input data-k="vat_rate" inputmode="decimal"></td>`, d, (tr) => {
      // percent/base are kept only while the amount is unchanged (they must stay consistent)
      tr.dataset.percent = d.percent || "";
      tr.dataset.base = d.base || "";
      tr.addEventListener("input", () => { tr.dataset.percent = ""; tr.dataset.base = ""; });
    }));
}

const rowValues = (tr: Element) => {
  const o: Record<string, string> = {};
  tr.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-k]").forEach((i) => (o[i.dataset.k!] = i.value.trim()));
  return o;
};

export function readForm(): Invoice {
  const inv: Invoice = { seller: {}, buyer: {}, lines: [], allowances: [] };
  for (const el of Array.from(form.elements) as HTMLInputElement[]) {
    if (!el.name) continue;
    const [a, b] = el.name.split(".");
    if (b) (inv[a] as Record<string, string>)[b] = el.value.trim();
    else inv[a] = el.value.trim();
  }
  linesEl.querySelectorAll("tr").forEach((tr) => inv.lines.push(rowValues(tr)));
  allowEl.querySelectorAll<HTMLTableRowElement>("tr").forEach((tr) =>
    inv.allowances!.push({ ...rowValues(tr), percent: tr.dataset.percent || "", base: tr.dataset.base || "" }));
  return inv;
}

const num = (v: string) =>
  parseFloat(String(v || "0").replace(/\s/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".")) || 0;
const fmt = (v: number) => v.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function updateTotals() {
  let net = 0, tax = 0;
  linesEl.querySelectorAll("tr").forEach((tr) => {
    const v = rowValues(tr);
    const amount = Math.round(num(v.quantity) * num(v.unit_price) * 100) / 100;
    net += amount;
    if (v.vat_category === "S") tax += (amount * num(v.vat_rate)) / 100;
  });
  allowEl.querySelectorAll("tr").forEach((tr) => {
    const v = rowValues(tr);
    const a = Math.abs(num(v.amount)) * (v.charge ? 1 : -1);
    net += a;
    if (v.vat_category === "S") tax += (a * num(v.vat_rate)) / 100;
  });
  const paid = num(field("prepaid_amount")?.value || "");
  const cur = field("currency")?.value || "EUR";
  $("#totals").textContent = `Netto ${fmt(net)} · USt ${fmt(tax)} · Brutto ${fmt(net + tax)}` +
    (paid ? ` · Zahlbetrag ${fmt(net + tax - paid)}` : "") + ` ${cur} (ca.)`;
}

export function markBad(names: string[]) {
  form.querySelectorAll(".bad").forEach((e) => e.classList.remove("bad"));
  names.forEach((n) => field(n)?.classList.add("bad"));
}

export function focusField(name: string) {
  const el = field(name);
  if (!el) return;
  el.scrollIntoView({ block: "center" });
  el.focus();
}

export const hasField = (name: string) => !!field(name);

$("#addline").onclick = () => { addLine({}); updateTotals(); };
$("#addallow").onclick = () => { addAllowance({}); updateTotals(); };
