// Field extraction for PDFs that have a text layer (not scans), using word positions from pdf.js.
//
// Plain text extraction scrambles typical invoice layouts (label and value in separate text boxes, two-column
// headers, overprinted "bold" text). Here the words are regrouped into visual rows by their y position and
// into segments by x gaps, then:
//   * labelled header fields are read row by row (Rechnungsnr., Datum, Leistungszeitraum, ...),
//   * the sender line ("Firma · Straße 1 · 12345 Ort") and the address window give seller and buyer,
//   * a line item is any row whose right-most amounts satisfy quantity x unit price = total,
//   * discounts ("5 % Nachlass"), prepayments ("Summe Abschlagszahlungen") and the VAT rate are picked up from
//     the totals block, and the stated amount due is compared with the recomputed one.
import { Invoice, Line, Party, allowance, invoice, line, lineNet, totals } from "./model";
import { Decimal, dec, dmax, money, plain, sum } from "./num";
import { U, findall } from "./re";
import { EMAIL_RE, IBAN_RE, TAXNR_RE, VAT_ID_RE, parseDate } from "./ingest";

const AMOUNT = /^[-−]?\d{1,3}(?:\.\d{3})*,\d{1,3}$|^[-−]?\d+,\d{1,3}$|^[-−]?\d{1,3}(?:,\d{3})*\.\d{2}$|^[-−]?\d+\.\d{2}$|^[-−]?\d+$/;
const DATE_SRC = String.raw`\d{1,2}\.\d{1,2}\.\d{2,4}|\d{4}-\d{2}-\d{2}`;
const DATE = new RegExp(DATE_SRC);
const DATE_FULL = new RegExp(`^(?:${DATE_SRC})$`);
const POSTCODE_CITY = U(String.raw`(?:^|\s)(?:D-|DE-|A-|AT-|CH-)?(\d{5}|\d{4})\s+([A-ZÄÖÜ][\wäöüßÄÖÜ.\- ]+?)\s*$`);
const LEGAL_FORM = U(String.raw`\b(GmbH|AG|UG|KG|OHG|GbR|e\.\s?K\.|e\.V\.|mbH|Ltd\.?|Inc\.?|LLC|SE|S\.A\.|B\.V\.)\b`);
const UNITS: Record<string, string> = {
  psch: "LS", pauschal: "LS", pausch: "LS", lsch: "LS", stk: "H87", "stück": "H87", st: "H87",
  pcs: "H87", pc: "H87", ang: "C62", h: "HUR", std: "HUR", "std.": "HUR", stunden: "HUR",
  hrs: "HUR", hr: "HUR", tag: "DAY", tage: "DAY", day: "DAY", days: "DAY", m: "MTR", lfm: "MTR",
  "m²": "MTK", m2: "MTK", qm: "MTK", "m³": "MTQ", m3: "MTQ", cbm: "MTQ", kg: "KGM", t: "TNE",
  l: "LTR", km: "KMT", monat: "MON", mon: "MON", month: "MON", x: "C62", einh: "C62", ea: "H87",
};
const unitKey = (w: string) => w.toLowerCase().replace(/\.+$/, "");
const TOTAL_WORDS = U(String.raw`\b(?:\w*summe|gesamt\w*|total|netto\w*|brutto\w*|mwst|mehrwertsteuer|umsatzsteuer|ust|` +
  String.raw`übertrag|uebertrag|zahlbetrag|rechnungsbetrag|nachlass|rabatt|skonto|abschlagszahlung\w*)\b`, "i");

export type Word = [x0: number, x1: number, text: string];

export class Row {
  constructor(public page: number, public top: number, public words: Word[], public width: number) {}
  get text() { return this.words.map((w) => w[2]).join(" "); }
  segments(gap = 14): [number, string][] {
    const out: [number, number, string][] = [];
    for (const [x0, x1, t] of this.words) {
      const last = out[out.length - 1];
      if (last && x0 - last[1] <= gap && t !== "·" && last[2] !== "·") { last[1] = x1; last[2] += " " + t; }
      else out.push([x0, x1, t]);
    }
    return out.filter((s) => s[2] !== "·").map(([x0, , t]) => [x0, t]);
  }
  left(frac = 0.55) { return this.words.filter(([x0, , t]) => x0 < this.width * frac && t !== "·").map((w) => w[2]).join(" "); }
}

/** A positioned word on a page; top is measured from the top edge (like pdfplumber). */
export interface PageWord { x0: number; x1: number; top: number; text: string }

/** Group the words of each page into rows, dropping fake-bold copies and overlapping duplicate boxes. */
export function buildRows(pages: { width: number; words: PageWord[] }[]): Row[] {
  const rows: Row[] = [];
  pages.forEach(({ width, words }, pno) => {
    // fake-bold text is printed several times with tiny offsets; drop those copies
    const uniq: PageWord[] = [];
    for (const w of words)
      if (!uniq.some((u) => u.text === w.text && Math.abs(u.x0 - w.x0) < 1.5 && Math.abs(u.top - w.top) < 1.5)) uniq.push(w);
    uniq.sort((a, b) => a.top - b.top || a.x0 - b.x0);
    const buckets: PageWord[][] = [];
    for (const w of uniq) {
      const b = buckets[buckets.length - 1];
      if (b && Math.abs(w.top - b[0].top) <= 3) b.push(w);
      else buckets.push([w]);
    }
    for (const b of buckets) {
      b.sort((a, c) => a.x0 - c.x0);
      const kept: Word[] = [];
      for (const w of b) {
        const k = kept[kept.length - 1];
        if (k && w.x0 < k[1] - 1) continue; // overlapping text box: keep the first
        if (k && w.text === k[2] && w.x0 - k[1] < 40 && /^\p{L}{3,}$/u.test(w.text)) continue; // duplicated text box
        kept.push([w.x0, w.x1, w.text]);
      }
      rows.push(new Row(pno, b[0].top, kept, width));
    }
  });
  return rows;
}

// Relative advance widths (Helvetica-ish) to place the words inside a pdf.js text run.
const NARROW = new Set("iljtfrI.,;:'!|()[]/ ");
const WIDE = new Set("mwMW@%");
const charW = (c: string) => (c === " " ? 0.28 : NARROW.has(c) ? 0.3 : WIDE.has(c) ? 0.85 : /[A-ZÄÖÜ0-9]/.test(c) ? 0.62 : 0.52);

/** Split a pdf.js text item (a run of glyphs with one x, y and width) into words with estimated positions. */
export function splitItem(str: string, x: number, top: number, width: number): PageWord[] {
  const total = [...str].reduce((a, c) => a + charW(c), 0) || 1;
  const out: PageWord[] = [];
  let pos = 0, start = -1, word = "";
  const chars = [...str];
  chars.forEach((c, i) => {
    if (c.trim() === "") {
      if (word) out.push({ x0: x + (start / total) * width, x1: x + (pos / total) * width, top, text: word });
      word = ""; start = -1;
    } else {
      if (start < 0) start = pos;
      word += c;
    }
    pos += charW(c);
    if (i === chars.length - 1 && word) out.push({ x0: x + (start / total) * width, x1: x + (pos / total) * width, top, text: word });
  });
  return out;
}

export function layoutText(rows: Row[]): string {
  const out: string[] = [];
  let page = -1;
  for (const r of rows) {
    if (r.page !== page) { page = r.page; out.push(`\n--- page ${page + 1} ---`); }
    out.push(r.segments().map(([, t]) => t).join(" | "));
  }
  return out.join("\n").trim();
}

export function hasTextLayer(rows: Row[]): boolean {
  const text = rows.slice(0, 200).map((r) => r.text).join(" ");
  return findall(/[A-Za-zÄÖÜäöü]{3,}/g, text).length >= 15 && !text.startsWith("Please wait");
}

// ------------------------------------------------------------------------------------------------ helpers
type Amt = [x: number, v: Decimal, raw: string];
function amounts(row: Row): Amt[] {
  const out: Amt[] = [];
  for (const [x0, , t] of row.words) {
    const tt = t.replace("−", "-").replace(/€+$/, "").trim();
    if (AMOUNT.test(tt) && !DATE_FULL.test(tt)) out.push([x0, dec(tt), tt]);
  }
  return out;
}
const isoDate = (s: string) => parseDate(s) || "";

function label(rows: Row[], pattern: string, value = String.raw`(\S+)`): string {
  const rx = U(String.raw`(?:^|\s)(?:` + pattern + String.raw`)\s*[:#.]?\s*` + value, "i");
  for (const r of rows) {
    const m = r.text.match(rx);
    if (m) return m[1].replace(/^[ :|]+|[ :|]+$/g, "");
  }
  return "";
}

// ------------------------------------------------------------------------------------------------- parse
export function fromLayout(rows: Row[]): [Invoice, string[]] {
  const inv = invoice(), notes: string[] = [];
  const full = rows.map((r) => r.text).join("\n");
  const first = rows.filter((r) => r.page === 0);
  const D = `(${DATE_SRC})`;

  // --- header fields
  inv.number = label(rows, String.raw`(?:rechnungs?[- ]?(?:nummer|nr\.?)|invoice\s*(?:number|no\.?|#)|beleg(?:nummer|nr\.?))`,
    String.raw`([A-Za-z0-9][\w\-/.]*\d[\w\-/.]*)`);
  inv.issue_date = isoDate(label(rows, String.raw`(?:rechnungsdatum|invoice\s*date|datum|date)`, D));
  inv.due_date = isoDate(label(rows, String.raw`(?:f[äa]llig(?:keitsdatum|\s+am|\s+bis)?|zahlbar\s+bis|due\s*date)`, D));
  let m = full.match(U(String.raw`(?:leistungs-?\s*zeitraum|abrechnungszeitraum|zeitraum|period)\s*:?\s*` + D +
    String.raw`\s*(?:bis|-|–|to)\s*` + D, "i"));
  if (m) { inv.period_start = isoDate(m[1]); inv.period_end = isoDate(m[2]); }
  inv.delivery_date = isoDate(label(rows, String.raw`(?:liefer|leistungs)datum|delivery\s*date`, D));
  inv.buyer_reference = label(rows, String.raw`(?:leitweg[- ]?id|buyer\s*reference|käuferreferenz|ihre\s+referenz)`, String.raw`([\w\-./]+)`);
  inv.order_reference = label(rows, String.raw`(?:bestell(?:nummer|nr\.?)|auftrags?(?:nummer|nr\.?)|order\s*(?:number|no\.?))`, String.raw`([\w\-./]*\d[\w\-./]*)`);
  inv.project_reference = label(rows, String.raw`(?:projekt(?:nummer|nr\.?)|project\s*(?:number|no\.?))`, String.raw`([\w\-./]*\d[\w\-./]*)`);
  let bv = label(rows, String.raw`(?:bauvorhaben|objekt|projekt)\b`, String.raw`([^\d:][^:]{2,80}?)(?:\s{2,}|\s+(?:Seite|Datum)\b|$)`);
  if (bv) {
    bv = bv.trim().replace(/^(.{4,}?)\s*\1$/su, "$1"); // "Umbau X Umbau X" (duplicated text box)
    inv.note = /bauvorhaben/i.test(full) ? `Bauvorhaben: ${bv}` : bv;
  }
  if (U(String.raw`\bschlussrechnung\b`, "i").test(full)) inv.type_code = /teilschlussrechnung/i.test(full) ? "876" : "877";
  else if (U(String.raw`\babschlags(?:rechnung)?\b.*rechnung`, "i").test(full.slice(0, 600))) inv.type_code = "875";
  else if (U(String.raw`\bgutschrift|credit\s+note\b`, "i").test(full.slice(0, 600))) inv.type_code = "381";

  // --- identifiers anywhere
  if ((m = full.match(U(IBAN_RE)))) inv.iban = m[1].replace(/ /g, "");
  if ((m = full.match(U(String.raw`(?:BIC|SWIFT)[^\n:]*:?\s*([A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b`)))) inv.bic = m[1];
  if ((m = full.match(U(VAT_ID_RE, "i")))) inv.seller.vat_id = m[1].replace(/ /g, "");
  if ((m = full.match(U(TAXNR_RE, "i")))) inv.seller.tax_number = m[1];
  const emails = findall(U(EMAIL_RE), first.map((r) => r.text).join("\n") || full);
  inv.seller.contact_name = label(first, String.raw`(?:ansprechp(?:artner|\.)?(?:in)?|kontakt|contact|sachbearbeiter(?:in)?)`,
    String.raw`([A-ZÄÖÜ][\w.\-]+(?:\s[A-ZÄÖÜ][\w.\-]+)?)`);
  inv.seller.phone = label(first, String.raw`(?:tel(?:efon)?\.?|phone|fon)`, String.raw`(\+?[\d][\d ()/\-]{5,}\d)`);
  if (emails.length) inv.seller.email = inv.seller.contact_email = emails[0];
  if ((m = full.match(U(String.raw`^\s*((?:zahlung|zahlbar|zahlungsziel|zahlungsbedingungen|payable|payment\s+terms)\b[^\n]{3,200})`, "im"))))
    inv.payment_terms = m[1].trim();

  parties(first, inv);

  // --- line items
  inv.lines = lines(rows);
  const rate = vatRate(rows);
  if (rate) for (const ln of inv.lines) ln.vat_rate = plain(rate);

  // --- totals block: discounts, prepayments, stated amount due
  const net = money(sum(inv.lines.map(lineNet)));
  for (const r of rows) {
    const t = r.text;
    if (/nachlass|rabatt|discount|preisnachlass/i.test(t) && !/skonto/i.test(t)) {
      const am = amounts(r);
      if (!am.length) continue;
      const pct = t.match(/(\d+(?:[.,]\d+)?)\s*%/);
      const amount = am[am.length - 1][1].abs();
      const base = am.slice(0, -1).find((a) => a[1].minus(net).abs().lte("0.05"));
      inv.allowances.push(allowance({
        reason: t.replace(/\s+[-−]?\s*[\d.,]+\s*€?\s*$/, "").replace(/€/g, "").trim().slice(0, 80) || "Nachlass",
        amount: money(amount).toFixed(2), percent: pct ? plain(pct[1]) : "", base: base ? base[1].toFixed() : "",
        vat_rate: inv.lines[0]?.vat_rate || "19",
      }));
    }
  }
  for (const r of rows) {
    if (/abschlagszahlung|anzahlung|vorauszahlung|bereits\s+(?:ge|be)zahlt|prepaid|paid\s+amount/i.test(r.text) &&
        /summe|gesamt|total|abzüglich|abzgl|erhalten/i.test(r.text)) {
      const seen = new Map<string, Decimal>();
      for (const a of amounts(r)) if (a[1].abs().gte(1)) seen.set(a[1].abs().toFixed(), a[1].abs());
      const vals = [...seen.values()].sort((a, b) => b.comparedTo(a));
      if (!vals.length) continue;
      const gross = vals.find((v) => vals.some((a) => vals.some((b) => !a.eq(v) && !b.eq(v) && a.plus(b).eq(v)))) || vals[0];
      inv.prepaid_amount = money(gross).toFixed(2);
      break;
    }
  }

  const computed = totals(inv);
  let stated: Decimal | null = null;
  for (const r of rows) {
    if (/zahlbetrag|zu\s+zahlen|amount\s+due|endbetrag|gesamtbetrag|rechnungsbetrag|total\s+due/i.test(r.text)) {
      const am = amounts(r);
      if (am.length) stated = am[am.length - 1][1].abs();
    }
  }
  if (inv.lines.length) {
    notes.push(`Read ${inv.lines.length} line item(s) from the PDF text layer (word positions).`);
    if (stated && !stated.eq(computed.payable))
      notes.push(`The document's amount due is ${stated.toFixed(2)}, the recomputed one is ${computed.payable.toFixed(2)}: ` +
        "check lines, discounts and prepayments.");
    else if (stated) notes.push(`Amount due ${stated.toFixed(2)} matches the document.`);
  } else notes.push("No line items recognised: add the positions by hand.");
  return [inv, notes];
}

/** Sender line + address window on page 1. */
function parties(rows: Row[], inv: Invoice): void {
  let senderIdx: number | null = null;
  for (let i = 0; i < Math.min(rows.length, 60); i++) {
    const r = rows[i];
    const segs = r.segments().filter(([x]) => x < r.width * 0.75).map(([, t]) => t);
    const joined = segs.join(" ");
    if ((r.text.includes("·") || r.text.includes("|") || segs.length >= 3) && POSTCODE_CITY.test(joined) && joined.length < 140) {
      const pcSeg = segs.find((s) => POSTCODE_CITY.test(s))!;
      const m = pcSeg.match(POSTCODE_CITY)!;
      inv.seller.postcode = m[1]; inv.seller.city = m[2].trim();
      const before = pcSeg.slice(0, m.index).trim();
      const others = segs.filter((s) => s !== pcSeg);
      if (before) others.push(before);
      const street = others.find((s) => /\d+\s?[a-zA-Z]?$/.test(s) && !LEGAL_FORM.test(s)) || "";
      const m2 = street.match(U(String.raw`([A-ZÄÖÜa-zäöüß][\wäöüß.\- ]*?\s\d+\s?[a-zA-Z]?)$`));
      inv.seller.street = m2 ? m2[1].trim() : street;
      const name = others.find((s) => s !== street && s !== before) || street.slice(0, street.length - inv.seller.street.length).trim();
      inv.seller.name = name.replace(/^[ ·,]+|[ ·,]+$/g, "");
      senderIdx = i;
      break;
    }
  }
  if (!inv.seller.name) {
    for (const r of rows.slice(0, 15)) if (LEGAL_FORM.test(r.left())) { inv.seller.name = r.left().slice(0, 80); break; }
  }

  // address blocks: consecutive left-column rows ending in "PLZ Ort" (below the sender line, if any)
  const start = senderIdx !== null ? senderIdx + 1 : 0;
  let blocks: [number, string[]][] = [];
  for (let i = start; i < Math.min(rows.length, start + 60) && blocks.length < 2; i++) {
    if (!POSTCODE_CITY.test(rows[i].left())) continue;
    const block = [rows[i]];
    const lower = blocks.length ? blocks[blocks.length - 1][0] : start;
    for (let j = i - 1; j >= lower && block[0].top - rows[j].top < 22; j--)
      if (rows[j].left()) block.unshift(rows[j]); // rows with only right-column text (Ansprechpartner …) are skipped
    blocks.push([i + 1, block.map((b) => b.left())]);
  }
  if (senderIdx === null && blocks.length) {
    // letterhead without a sender line: the block that carries the seller's name (or the first) is the seller
    if (!inv.seller.name || blocks[0][1].some((t) => t.includes(inv.seller.name))) {
      fillParty(inv.seller, blocks[0][1]);
      blocks = blocks.slice(1);
    }
  }
  if (blocks.length) fillParty(inv.buyer, blocks[0][1]);
}

const BUYER_MARK = U(String.raw`^(?:rechnungs(?:empfänger|adresse)|bill(?:ed)?\s*to|invoice\s*to|kunde|customer|an)\b\s*:?\s*`, "i");

function fillParty(p: Party, texts: string[]): void {
  const m = texts[texts.length - 1].match(POSTCODE_CITY)!;
  p.postcode = m[1]; p.city = m[2].trim();
  let rest = texts.slice(0, -1).map((t) => t.replace(BUYER_MARK, "")).filter(Boolean);
  let streetI = -1;
  for (let k = rest.length - 1; k >= 0; k--) if (/\d+\s?[a-zA-Z]?$/.test(rest[k])) { streetI = k; break; }
  if (streetI >= 0) { p.street = rest[streetI]; rest = rest.slice(0, streetI); }
  const name = rest.filter((t) => !U(String.raw`^(?:z\.\s?H(?:d)?\.?|zu\s+Händen|Attn|c/o|Herrn?|Frau|Fr\.|Hr\.)\b`, "i").test(t) &&
    !/rechnung|invoice/i.test(t));
  if (name.length && !p.name) p.name = name.join(" ").slice(0, 120);
}

function vatRate(rows: Row[]): Decimal | null {
  for (const r of rows) {
    if (U(String.raw`mwst|mehrwertsteuer|umsatzsteuer|\bust\b|\bvat\b`, "i").test(r.text)) {
      const m = r.text.match(/(\d{1,2}(?:[.,]\d{1,2})?)\s*%/);
      if (m) return dec(m[1]);
      for (const [, v, raw] of amounts(r)) if ([19, 7, 0, 16, 5, 20, 10].some((x) => v.eq(x)) && raw.includes(",")) return v;
    }
  }
  return null;
}

function lines(rows: Row[]): Line[] {
  const out: Line[] = [];
  rows.forEach((r, i) => {
    if (DATE.test(r.text)) return;
    const am = amounts(r);
    if (am.length < 2) return;
    const minX = Math.min(...am.map((a) => a[0]));
    const nameWords = r.words.filter((w) => w[0] < minX && !AMOUNT.test(w[2]));
    let name = nameWords.filter((w) => !(unitKey(w[2]) in UNITS)).map((w) => w[2]).join(" ");
    if (TOTAL_WORDS.test(name)) return;
    // quantity x price = total, total right-most
    const [totalX, total] = am.reduce((a, b) => (b[0] > a[0] ? b : a));
    const tolerance = dmax(new Decimal("0.011"), total.abs().times("0.0005"));
    let found: [Decimal, Decimal] | null = null;
    outer: for (const [qx, q] of am) for (const [px, p] of am) {
      if (qx === px || qx === totalX || px === totalX || q.isZero()) continue;
      if (q.times(p).minus(total).abs().lte(tolerance)) { found = [q, p]; break outer; }
    }
    if (!found && am.length === 2 && am[0][1].eq(am[1][1]) && name) found = [new Decimal(1), total]; // "Pauschale  500,00  500,00"
    if (!found) return;
    let [q, p] = found;
    const uw = r.words.find((w) => unitKey(w[2]) in UNITS);
    const unit = uw ? UNITS[unitKey(uw[2])] : "C62";
    // continuation rows: text only, aligned with the description column
    const xName = nameWords.length ? nameWords[0][0] : null;
    for (let k = i + 1; xName !== null && k < rows.length && rows[k].page === r.page && rows[k].top - rows[k - 1].top < 16; k++) {
      const nxt = rows[k];
      if (amounts(nxt).length || Math.abs(nxt.words[0][0] - xName) > 6) break;
      name += " " + nxt.text;
    }
    name = name.replace(/\s*\/\s*$/, "").trim();
    if (q.isNegative() && p.isNegative()) { q = q.negated(); p = p.negated(); }
    out.push(line({ name: name || "Position", quantity: plain(q), unit, unit_price: p.toFixed() }));
  });
  return out;
}

