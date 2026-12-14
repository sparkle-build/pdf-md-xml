// Turn CSV, any XML, or free text (Markdown from Docling, plain text) into the Invoice model.
// Extraction from free text is heuristic: the UI shows the fields for review before export.
import { Invoice, Line, Party, invoice, line, totals } from "./model";
import { Decimal, dec, dmax, plain } from "./num";
import { U, findall } from "./re";
import { kind, readInvoiceXml } from "./readers";
import { localName, parseXml } from "./xml";

// ---------------------------------------------------------------- field-name synonyms
export const FIELDS: Record<string, string[]> = {
  number: ["invoicenumber", "invoiceno", "invoiceid", "rechnungsnummer", "rechnungsnr", "rechnungnr", "belegnummer", "number", "id"],
  issue_date: ["issuedate", "invoicedate", "date", "rechnungsdatum", "datum", "belegdatum"],
  due_date: ["duedate", "paymentduedate", "faelligkeitsdatum", "fälligkeitsdatum", "faelligam", "zahlbarbis", "fällig", "faellig"],
  delivery_date: ["deliverydate", "lieferdatum", "leistungsdatum"],
  currency: ["currency", "currencycode", "waehrung", "währung"],
  buyer_reference: ["buyerreference", "leitwegid", "leitweg", "käuferreferenz", "kaeuferreferenz", "reference"],
  order_reference: ["orderreference", "ordernumber", "orderno", "bestellnummer", "bestellnr", "po", "ponumber"],
  note: ["note", "notes", "bemerkung", "hinweis"],
  payment_terms: ["paymentterms", "terms", "zahlungsbedingungen", "zahlungsziel"],
  iban: ["iban", "accountiban"],
  bic: ["bic", "swift"],
  account_name: ["accountname", "kontoinhaber", "accountholder"],
  "seller.name": ["sellername", "suppliername", "vendorname", "verkäufer", "verkaeufer", "lieferant", "rechnungssteller", "seller", "supplier", "vendor"],
  "seller.street": ["sellerstreet", "selleraddress", "supplierstreet", "supplieraddress", "vendoraddress"],
  "seller.city": ["sellercity", "suppliercity", "vendorcity"],
  "seller.postcode": ["sellerpostcode", "sellerzip", "sellerpostalcode", "supplierpostcode", "supplierzip", "vendorzip"],
  "seller.country": ["sellercountry", "suppliercountry", "vendorcountry"],
  "seller.vat_id": ["sellervatid", "suppliervatid", "vendorvatid", "vatid", "ustidnr", "ustid", "umsatzsteueridentifikationsnummer", "vatnumber"],
  "seller.tax_number": ["sellertaxnumber", "steuernummer", "steuernr", "taxnumber"],
  "seller.email": ["selleremail", "supplieremail", "vendoremail"],
  "seller.contact_name": ["sellercontact", "suppliercontact", "contactname", "ansprechpartner"],
  "seller.phone": ["sellerphone", "supplierphone", "phone", "telefon", "tel"],
  "seller.contact_email": ["sellercontactemail", "contactemail"],
  "buyer.name": ["buyername", "customername", "clientname", "käufer", "kaeufer", "kunde", "rechnungsempfänger", "rechnungsempfaenger", "buyer", "customer", "client", "billto"],
  "buyer.street": ["buyerstreet", "buyeraddress", "customerstreet", "customeraddress", "clientaddress"],
  "buyer.city": ["buyercity", "customercity", "clientcity"],
  "buyer.postcode": ["buyerpostcode", "buyerzip", "buyerpostalcode", "customerpostcode", "customerzip", "clientzip"],
  "buyer.country": ["buyercountry", "customercountry", "clientcountry"],
  "buyer.vat_id": ["buyervatid", "customervatid", "clientvatid"],
  "buyer.email": ["buyeremail", "customeremail", "clientemail"],
};
export const LINE_FIELDS: Record<string, string[]> = {
  name: ["itemname", "item", "product", "productname", "description", "bezeichnung", "artikel", "leistung", "beschreibung", "position", "linename", "service", "name"],
  quantity: ["quantity", "qty", "menge", "anzahl", "invoicedquantity", "billedquantity"],
  unit: ["unit", "unitcode", "einheit", "uom"],
  unit_price: ["unitprice", "price", "netprice", "preis", "einzelpreis", "stückpreis", "stueckpreis", "rate", "priceamount", "chargeamount"],
  vat_rate: ["vatrate", "vat", "taxrate", "tax", "mwst", "ust", "steuersatz", "percent", "rateapplicablepercent"],
  vat_category: ["vatcategory", "taxcategory", "steuerkategorie"],
  line_total: ["linetotal", "total", "amount", "netamount", "gesamt", "betrag", "summe", "lineextensionamount"],
};
const invert = (m: Record<string, string[]>) => {
  const out = new Map<string, string>();
  for (const [k, syns] of Object.entries(m)) for (const s of syns) if (!out.has(s)) out.set(s, k);
  return out;
};
const LOOKUP = invert(FIELDS);
const LINE_LOOKUP = invert(LINE_FIELDS);
const UNITS: Record<string, string> = {
  stk: "H87", "stück": "H87", stueck: "H87", pcs: "H87", piece: "H87", pc: "H87", h: "HUR", std: "HUR",
  stunde: "HUR", stunden: "HUR", hour: "HUR", hours: "HUR", hrs: "HUR", tag: "DAY", tage: "DAY",
  day: "DAY", days: "DAY", kg: "KGM", m: "MTR", l: "LTR", pauschal: "LS", psch: "LS", lump: "LS",
  monat: "MON", month: "MON", x: "C62", "": "C62",
};

export type Notes = string[];
export const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_\-.:/#()]+/g, "");

/** Set a model path ("number", "seller.name") unless it already has a value. Dates are normalised to ISO. */
export function setField(inv: Invoice, key: string, value: string | undefined | null, overwrite = false): void {
  let v = (value || "").trim();
  if (!v) return;
  const [a, b] = key.includes(".") ? key.split(".") : [null, key];
  const obj = (a ? inv[a as "seller" | "buyer"] : inv) as unknown as Record<string, string>;
  if (!(b in obj)) return;
  if (overwrite || !obj[b] || b === "country" || b === "currency") {
    if (key.endsWith("date")) v = parseDate(v) || v;
    obj[b] = v;
  }
}

function lineFrom(values: Record<string, string>): Line | null {
  if (!values.name && !values.unit_price && !values.line_total) return null;
  const qty = values.quantity || "1";
  let price = values.unit_price;
  if (!price && values.line_total) {
    const q = dec(qty);
    price = dec(values.line_total).dividedBy(q.isZero() ? 1 : q).toString();
  }
  const unit = values.unit || "";
  return line({
    name: values.name || "Position", quantity: plain(qty), unit: UNITS[unit.toLowerCase()] ?? (unit.toUpperCase() || "C62"),
    unit_price: plain(price), vat_rate: plain(values.vat_rate || "19"), vat_category: (values.vat_category || "S").toUpperCase(),
  });
}

// ------------------------------------------------------------------------------ dates
const MONTHS: Record<string, number> = {};
["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].forEach((m, i) => (MONTHS[m] = i + 1));
Object.assign(MONTHS, { "mär": 3, mrz: 3, mai: 5, okt: 10, dez: 12, januar: 1, februar: 2, "märz": 3, juni: 6, juli: 7 });

export function parseDate(s: string): string | null {
  s = s.trim();
  let y: string, mo: string | number, d: string, m: RegExpMatchArray | null;
  if ((m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/))) [, y, mo, d] = m;
  else if ((m = s.match(/(\d{1,2})[./](\d{1,2})[./](\d{2,4})/))) {
    [, d, mo, y] = m;
    if (y.length === 2) y = "20" + y;
  } else if ((m = s.match(/^(\d{4})(\d{2})(\d{2})$/))) [, y, mo, d] = m;
  else if ((m = s.match(/(\d{1,2})\.?\s+([A-Za-zäÄ]{3,9})\.?\s+(\d{4})/))) {
    let name: string;
    [, d, name, y] = m;
    const n = MONTHS[name.toLowerCase()] || MONTHS[name.toLowerCase().slice(0, 3)];
    if (!n) return null;
    mo = n;
  } else return null;
  const Y = +y, M = +mo, D = +d;
  if (!(M >= 1 && M <= 12 && D >= 1 && D <= 31)) return null;
  const dt = new Date(Date.UTC(Y, M - 1, D));
  if (dt.getUTCDate() !== D) return null;
  return `${String(Y).padStart(4, "0")}-${String(M).padStart(2, "0")}-${String(D).padStart(2, "0")}`;
}

// ------------------------------------------------------------------------------- CSV
function sniffDelimiter(text: string): string {
  const sample = text.slice(0, 4096).split(/\r?\n/).filter((l) => l.trim()).slice(0, 10);
  let best = ",", score = -1;
  for (const d of [",", ";", "\t", "|"]) {
    const counts = sample.map((l) => parseCsvLine(l, d).length);
    if (counts[0] < 2) continue;
    const consistent = counts.filter((c) => c === counts[0]).length;
    const s = consistent * 100 + counts[0];
    if (s > score) { score = s; best = d; }
  }
  return best;
}
function parseCsvLine(l: string, d: string): string[] {
  return parseCsv(l, d)[0] || [];
}
export function parseCsv(text: string, d: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"' && cell === "") q = true;
    else if (c === d) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export function fromCsv(text: string): [Invoice, Notes] {
  text = text.replace(/^﻿/, "");
  const rows = parseCsv(text, sniffDelimiter(text)).filter((r) => r.some((c) => c.trim()));
  const inv = invoice(), notes: Notes = [];
  if (!rows.length) return [inv, ["The CSV file is empty."]];
  if (rows.every((r) => r.length === 2) && !rows[0].slice(1).some((c) => LINE_LOOKUP.get(norm(c)))) {
    // key,value layout; repeated "item"/"quantity"/"price" keys start new lines
    let current: Record<string, string> = {};
    for (const [k, v] of rows) {
      const n = norm(k);
      if (LOOKUP.has(n) && !LINE_LOOKUP.has(n)) setField(inv, LOOKUP.get(n)!, v);
      else if (LINE_LOOKUP.has(n)) {
        const lk = LINE_LOOKUP.get(n)!;
        if (lk in current) {
          const ln = lineFrom(current);
          if (ln) inv.lines.push(ln);
          current = {};
        }
        current[lk] = v;
      }
    }
    const ln = lineFrom(current);
    if (ln) inv.lines.push(ln);
    notes.push("Read the CSV as key/value pairs.");
    return [inv, notes];
  }
  const header = rows[0].map(norm);
  const headMap = new Map<number, string>(), lineMap = new Map<number, string>(), unknown: string[] = [];
  header.forEach((h, i) => {
    if (LOOKUP.has(h) && !(LINE_LOOKUP.has(h) && ["description", "name", "id", "number"].includes(h))) headMap.set(i, LOOKUP.get(h)!);
    if (LINE_LOOKUP.has(h)) lineMap.set(i, LINE_LOOKUP.get(h)!);
    if (!headMap.has(i) && !lineMap.has(i)) unknown.push(rows[0][i]);
  });
  for (const row of rows.slice(1)) {
    for (const [i, key] of headMap) if (i < row.length && !lineMap.has(i)) setField(inv, key, row[i]);
    const vals: Record<string, string> = {};
    for (const [i, key] of lineMap) if (i < row.length && row[i].trim()) vals[key] = row[i];
    const ln = lineFrom(vals);
    if (ln) inv.lines.push(ln);
  }
  notes.push(`Read ${inv.lines.length} line item(s) from ${rows.length - 1} CSV row(s).`);
  if (unknown.length) notes.push("Ignored CSV columns: " + unknown.join(", "));
  return [inv, notes];
}

// ----------------------------------------------------------------------- generic XML
const elementKids = (el: Element) => [...(el.childNodes as unknown as Node[])].filter((n) => n.nodeType === 1) as Element[];
function descendants(el: Element, out: Element[] = []): Element[] {
  for (const c of elementKids(el)) { out.push(c); descendants(c, out); }
  return out;
}
const ancestors = (el: Element) => {
  const out: Element[] = [];
  for (let p = el.parentNode; p && p.nodeType === 1; p = p.parentNode) out.push(p as Element);
  return out;
};
const attrs = (el: Element) => [...(el.attributes as unknown as Attr[])].filter((a) => !/^xmlns(:|$)/.test(a.name));
const leafText = (el: Element) => (elementKids(el).length === 0 ? (el.textContent || "").trim() : "");

/** Any XML: map leaf element/attribute names through the synonym table; repeated groups that contain a
 *  quantity or price become line items. */
export function fromGenericXml(root: Element): [Invoice, Notes] {
  const inv = invoice(), used = new Set<Element>();
  const all = descendants(root);
  for (const el of all) {
    const kids = new Map<string, string>();
    for (const c of elementKids(el)) if (elementKids(c).length === 0) kids.set(norm(localName(c)), (c.textContent || "").trim());
    for (const a of attrs(el)) kids.set(norm(a.localName || a.name), a.value);
    const keys = new Set([...kids.keys()].filter((k) => LINE_LOOKUP.has(k)).map((k) => LINE_LOOKUP.get(k)!));
    if ((keys.has("quantity") || keys.has("unit_price")) && (keys.has("name") || keys.size >= 2) && !ancestors(el).some((a) => used.has(a))) {
      const leaf = new Map<string, string>();
      for (const a of attrs(el)) leaf.set(norm(a.localName || a.name), a.value);
      for (const c of descendants(el)) {
        const t = leafText(c), n = norm(localName(c));
        if (t && !leaf.has(n)) leaf.set(n, t);
      }
      const vals: Record<string, string> = {};
      for (const [k, v] of leaf) if (LINE_LOOKUP.has(k) && v && !(LINE_LOOKUP.get(k)! in vals)) vals[LINE_LOOKUP.get(k)!] = v;
      const ln = lineFrom(vals);
      if (ln) { inv.lines.push(ln); used.add(el); }
    }
  }
  const CTX: [string, string[]][] = [
    ["seller", ["seller", "supplier", "vendor", "verkaeufer", "lieferant", "rechnungssteller"]],
    ["buyer", ["buyer", "customer", "client", "kaeufer", "kunde", "empfaenger", "billto"]],
  ];
  for (const el of all) {
    const t = leafText(el);
    if (!t) continue;
    const anc = ancestors(el);
    if (anc.some((a) => used.has(a))) continue;
    const tag = norm(localName(el));
    let ctx = "";
    outer: for (const a of anc) {
      const an = norm(localName(a));
      for (const [c, words] of CTX) if (words.some((w) => an.includes(w))) { ctx = c; break outer; }
    }
    const is = (...xs: string[]) => xs.includes(tag);
    let key: string | null = null;
    if (ctx && LOOKUP.has(ctx + tag)) key = LOOKUP.get(ctx + tag)!;
    else if (ctx && is("name", "company", "firma", "registrationname")) key = `${ctx}.name`;
    else if (ctx && is("street", "streetname", "strasse", "straße", "address", "addressline", "lineone")) key = `${ctx}.street`;
    else if (ctx && is("city", "cityname", "ort", "stadt")) key = `${ctx}.city`;
    else if (ctx && is("zip", "postcode", "postalcode", "postalzone", "plz", "postcodecode")) key = `${ctx}.postcode`;
    else if (ctx && is("country", "countrycode", "land", "countryid", "identificationcode")) key = `${ctx}.country`;
    else if (ctx && is("email", "mail", "electronicmail", "endpointid")) key = `${ctx}.email`;
    else if (ctx && is("vatid", "vat", "ustid", "taxid", "companyid")) key = `${ctx}.vat_id`;
    else if (LOOKUP.has(tag) && !(ctx === "" && tag === "name")) key = LOOKUP.get(tag)!;
    if (key) setField(inv, key, t);
  }
  return [inv, [`Unknown XML vocabulary <${localName(root)}>: mapped fields by element names ` +
    `(${inv.lines.length} line item(s)). Check the fields below.`]];
}

// ------------------------------------------------------------------------ free text
export const AMOUNT = String.raw`-?\d{1,3}(?:[.\s]\d{3})*(?:,\d{2})|-?\d+(?:[.,]\d{1,4})?`;
const LABELS: Record<string, string> = {
  number: String.raw`(?:rechnungs?[- ]?(?:nummer|nr\.?)|invoice\s*(?:number|no\.?|#)|beleg(?:nummer|nr\.?))`,
  issue_date: String.raw`(?:rechnungsdatum|invoice\s*date|datum|date(?:\s+of\s+issue)?)`,
  due_date: String.raw`(?:f[äa]llig(?:keitsdatum|\s+am|\s+bis)?|zahlbar\s+bis|due\s*date|payment\s+due)`,
  delivery_date: String.raw`(?:liefer(?:datum)?|leistungs(?:datum|zeitraum)|delivery\s*date|service\s*date)`,
  buyer_reference: String.raw`(?:leitweg[- ]?id|buyer\s*reference|käuferreferenz|ihre\s+referenz|your\s+reference)`,
  order_reference: String.raw`(?:bestell(?:nummer|nr\.?)|order\s*(?:number|no\.?)|po\s*(?:number|no\.?)?)`,
};
export const VAT_ID_RE = String.raw`(?:USt[- .]?Id(?:Nr)?\.?|UST-ID|VAT\s*(?:ID|No\.?|Reg\.?\s*No\.?))\s*[:.]?\s*([A-Z]{2}(?:\s?[0-9A-Z]){8,12})\b`;
export const IBAN_RE = String.raw`\b([A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?)\b`;
export const EMAIL_RE = String.raw`[\w.+-]+@[\w-]+\.[\w.-]+`;
export const TAXNR_RE = String.raw`Steuer(?:nummer|nr\.?)\s*[:.]?\s*(\d{2,3}/\d{3,4}/\d{4,5}|\d{10,13})`;

export function fromText(text: string): [Invoice, Notes] {
  const inv = invoice(), notes: Notes = [];
  const plainText = text.replace(/[*_`#>]/g, "");
  const flat = plainText.replace(/\s*\|\s*/g, " | ");
  for (const [key, label] of Object.entries(LABELS)) {
    const m = flat.match(U(String.raw`\b` + label + String.raw`(?![A-Za-zäöü])\s*[:#]?\s*\|?\s*([A-Za-z0-9][\w\-/.]*(?:[ .][A-Za-zäÄ]{3,9}\.?\s+\d{4})?)`, "i"));
    if (m) {
      let val = m[1].replace(/^[ |]+|[ |]+$/g, "");
      if (key.endsWith("date")) val = parseDate(val) || "";
      setField(inv, key, val);
    }
  }
  let m: RegExpMatchArray | null;
  if ((m = plainText.match(U(IBAN_RE)))) inv.iban = m[1].replace(/ /g, "");
  if ((m = plainText.match(U(String.raw`(?:BIC|SWIFT)\s*[:]?\s*([A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b`)))) inv.bic = m[1];
  let vats = findall(U(String.raw`\b((?:DE|AT|FR|NL|BE|IT|ES|LU|PL|CZ|DK|SE|FI|IE|PT|CH)\s?\d[\d ]{7,11}\d)\b`), plainText);
  vats = vats.map((v) => v.replace(/ /g, "")).filter((v) => !v.startsWith(inv.iban.slice(0, 4) || "##"));
  if ((m = plainText.match(U(VAT_ID_RE, "i")))) inv.seller.vat_id = m[1].replace(/ /g, "");
  else if (vats.length) inv.seller.vat_id = vats[0];
  const others = vats.filter((v) => v !== inv.seller.vat_id);
  if (others.length) inv.buyer.vat_id = others[0];
  if ((m = plainText.match(U(TAXNR_RE, "i")))) inv.seller.tax_number = m[1];
  if ((m = plainText.match(/(?:Tel(?:efon)?\.?|Phone|Fon)\s*[:.]?\s*(\+?[\d ()/-]{6,})/i))) inv.seller.phone = m[1].trim();
  const emails = findall(U(EMAIL_RE), plainText);
  if (emails.length) {
    inv.seller.email = inv.seller.contact_email = emails[0];
    if (emails.length > 1) inv.buyer.email = emails[1];
  }
  if ((m = plainText.match(/EUR|USD|CHF|GBP/))) inv.currency = m[0];
  if ((m = plainText.match(U(String.raw`^\s*((?:zahlbar|zahlungsziel|zahlungsbedingungen|payable|payment\s+terms)\b[^\n]{3,160})`, "im"))))
    inv.payment_terms = m[1].replace(/^[ |]+|[ |]+$/g, "");
  partiesFromText(plainText, inv);
  inv.lines = linesFromMarkdown(text);
  if (!inv.lines.length) inv.lines = linesFromPlain(plainText);
  if ((m = plainText.match(/(?:USt|MwSt|VAT|Umsatzsteuer)\.?\s*(\d{1,2}(?:[.,]\d+)?)\s*%/i))) {
    const rate = m[1];
    for (const ln of inv.lines) if (ln.vat_rate === "19" && !/\b19\b/.test(rate)) ln.vat_rate = plain(rate);
  }
  const total = plainText.match(U(String.raw`(?:gesamt(?:betrag)?|brutto(?:betrag)?|rechnungsbetrag|total\s*(?:amount|due)?|amount\s+due|zu\s+zahlen)[^\n\d-]{0,40}(` + AMOUNT + ")", "i"));
  if (total) {
    const stated = dec(total[1]), computed = totals(inv).gross;
    if (inv.lines.length && !stated.isZero() && stated.minus(computed).abs().gt(0.02))
      notes.push(`Total on the document is ${stated.toFixed()}, line items add up to ${computed.toFixed(2)} gross: check the lines.`);
  }
  if (!inv.lines.length) notes.push("No line-item table found: add the positions by hand.");
  notes.push("Fields were extracted from text heuristically: review them before exporting.");
  return [inv, notes];
}

function partiesFromText(text: string, inv: Invoice): void {
  const lines = text.split("\n").map((l) => l.replace(/^[ |]+|[ |]+$/g, "")).filter((l) => l && !/^[-|: ]+$/.test(l));
  const addrRe = U(String.raw`^(?:(?:D|DE|A|AT|CH)[- ])?(\d{4,5})\s+([A-ZÄÖÜa-zäöüß][\wäöüÄÖÜß .\-/()]+)$`);
  const hits = lines.map((l, i) => (addrRe.test(l) ? i : -1)).filter((i) => i >= 0);
  const buyerIdx = lines.findIndex((l) => U(String.raw`^(?:rechnungs(?:empfänger|adresse)|bill(?:ed)?\s*to|invoice\s*to|kunde|customer|an)\b`, "i").test(l));
  const fill = (p: Party, i: number) => {
    const [, pc, city] = lines[i].match(addrRe)!;
    p.postcode = pc; p.city = city.trim();
    let j = i - 1;
    if (i >= 1 && /\d/.test(lines[i - 1]) && !addrRe.test(lines[i - 1])) { p.street = lines[i - 1]; j = i - 2; }
    if (j >= 0 && !p.name && lines[j].length < 80 && !/rechnung|invoice/i.test(lines[j]))
      p.name = lines[j].replace(U(String.raw`^(?:rechnungsempfänger|bill(?:ed)?\s*to|invoice\s*to|an)\s*:?\s*`, "i"), "");
  };
  if (buyerIdx >= 0) {
    const after = hits.filter((i) => i > buyerIdx), before = hits.filter((i) => i < buyerIdx);
    if (after.length) {
      fill(inv.buyer, after[0]);
      if (!inv.buyer.name) inv.buyer.name = lines[buyerIdx + 1];
    }
    if (before.length) fill(inv.seller, before[0]);
    else if (after.length > 1) fill(inv.seller, after[1]);
  } else if (hits.length) {
    fill(inv.seller, hits[0]);
    if (hits.length > 1) fill(inv.buyer, hits[1]);
  }
  if (!inv.seller.name && lines.length) inv.seller.name = lines[0].slice(0, 80);
}

export function linesFromMarkdown(md: string): Line[] {
  const rows = md.split("\n").filter((l) => l.trim().startsWith("|"))
    .map((l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
  const out: Line[] = [];
  let header: (string | undefined)[] | null = null;
  for (const r of rows) {
    if (r.every((c) => /^[-: ]*$/.test(c))) continue;
    const keys = r.map((c) => LINE_LOOKUP.get(norm(c.replace(/\(.*?\)|in\s+\w+|€|eur/gi, ""))));
    const nKeys = keys.filter(Boolean).length;
    if (header === null || (nKeys >= 2 && !r.some((c) => /\d/.test(c)))) {
      if (nKeys >= 2) header = keys;
      continue;
    }
    const vals: Record<string, string> = {};
    header.forEach((k, i) => { if (k && r[i]) vals[k] = r[i]; });
    if (!/\d/.test((vals.unit_price || "") + (vals.line_total || ""))) continue;
    if (/summe|total|netto|brutto|mwst|ust|zwischensumme|subtotal/i.test(vals.name || "")) continue;
    const qm = (vals.quantity || "").match(U(String.raw`^\s*(` + AMOUNT + String.raw`)\s*([A-Za-zäö.]*)`));
    if (qm) {
      vals.quantity = qm[1];
      if (!vals.unit) vals.unit = qm[2].replace(/\.+$/, "");
    }
    const ln = lineFrom(vals);
    if (ln) out.push(ln);
  }
  return out;
}

const tol = (total: Decimal) => dmax(total.abs().times("0.01"), new Decimal("0.05"));

/** Rows like 'Webdesign  10 Std  85,00  850,00' (name, qty [unit], unit price, total). */
function linesFromPlain(text: string): Line[] {
  const out: Line[] = [];
  const pat = U(String.raw`^(?:\d{1,3}\s+)?(?<name>[A-Za-zÄÖÜäöüß][^\d\n]{2,}?)\s+(?<qty>\d+(?:[.,]\d+)?)\s*(?<unit>[A-Za-zä.]{0,8})\s+` +
    `(?<price>${AMOUNT})\\s*(?:€|EUR)?\\s+(?<total>${AMOUNT})\\s*(?:€|EUR)?$`);
  for (const l of text.split("\n")) {
    const m = l.trim().match(pat);
    if (!m?.groups || /summe|total|netto|brutto|mwst|ust/i.test(m.groups.name)) continue;
    const g = m.groups, qty = dec(g.qty), price = dec(g.price), total = dec(g.total);
    if (!qty.isZero() && qty.times(price).minus(total).abs().lte(tol(total))) {
      const ln = lineFrom({ name: g.name.trim(), quantity: g.qty, unit: g.unit.replace(/\.+$/, ""), unit_price: g.price });
      if (ln) out.push(ln);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------- entry
export interface Ingested {
  invoice: Invoice;
  notes: Notes;
  /** The upload (or its PDF attachment) when it already was a UBL/CII invoice, for validation as received. */
  originalXml: string | null;
  engine: string;
  sourceText: string;
}

/** XML text -> Invoice (UBL/CII read exactly, anything else mapped by element names). */
export function ingestXml(xml: string, name = "upload.xml"): Ingested {
  const root = parseXml(xml).documentElement as unknown as Element;
  const inv = readInvoiceXml(root);
  if (inv) return { invoice: inv, notes: [`Read a ${kind(root)!.toUpperCase()} invoice (${localName(root)}) from ${name}.`], originalXml: xml, engine: "xml", sourceText: "" };
  const [g, notes] = fromGenericXml(root);
  return { invoice: g, notes, originalXml: null, engine: "xml", sourceText: "" };
}
