// Invoice model -> human-readable PDF (pdf-lib, runs in the browser), with the XRechnung XML attached inside it.
// The attachment makes the PDF round-trip (uploading it again reads the exact XML back). It is a plain
// PDF attachment, not a PDF/A-3 ZUGFeRD/Factur-X container.
import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from "pdf-lib";
import { EXEMPT, Invoice, Party, isCharge, lineNet, signedAllowance, taxBreakdown, totals } from "./model";
import { Decimal, dec, money, plain } from "./num";

const UNIT_LABEL: Record<string, string> = {
  C62: "Stk", H87: "Stk", HUR: "Std", DAY: "Tag", KGM: "kg", MTR: "m", LTR: "l", LS: "psch", MON: "Monat", XPP: "Stk",
  MTK: "m²", MTQ: "m³", TNE: "t", KMT: "km",
};
export const TYPE_LABEL: Record<string, string> = {
  "380": "Rechnung / Invoice", "381": "Gutschrift / Credit note", "384": "Korrekturrechnung / Corrected invoice",
  "326": "Teilrechnung / Partial invoice", "875": "Abschlagsrechnung (Bau)", "876": "Teilschlussrechnung (Bau)",
  "877": "Schlussrechnung (Bau) / Final invoice",
};

export function fmt(v: Decimal | string, cur = ""): string {
  const d = money(dec(v));
  const [i, f] = d.abs().toFixed(2).split(".");
  const s = (d.isNegative() ? "-" : "") + i.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "," + f;
  return `${s} ${cur}`.trim();
}
const qty = (v: string) => plain(v).replace(".", ",");
const date = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
};

const MM = 72 / 25.4;
const A4: [number, number] = [595.28, 841.89];
const GREY = rgb(0.33, 0.33, 0.33), LINE = rgb(0.835, 0.855, 0.882), HEAD = rgb(0.933, 0.945, 0.961);

class Writer {
  doc!: PDFDocument; font!: PDFFont; bold!: PDFFont;
  page!: PDFPage; y = 0; pages: PDFPage[] = [];
  private ok = new Map<string, boolean>();
  async init() {
    this.doc = await PDFDocument.create();
    this.font = await this.doc.embedFont(StandardFonts.Helvetica);
    this.bold = await this.doc.embedFont(StandardFonts.HelveticaBold);
    this.newPage();
  }
  newPage() {
    this.page = this.doc.addPage(A4);
    this.pages.push(this.page);
    this.y = A4[1] - 18 * MM;
  }
  /** Standard fonts are WinAnsi only: replace anything else so drawing never throws. */
  safe(s: string): string {
    return [...(s || "").replace(/\s+/g, " ")].map((c) => {
      if (!this.ok.has(c)) { try { this.font.encodeText(c); this.ok.set(c, true); } catch { this.ok.set(c, false); } }
      return this.ok.get(c) ? c : "?";
    }).join("");
  }
  width(s: string, size: number, b = false) { return (b ? this.bold : this.font).widthOfTextAtSize(this.safe(s), size); }
  wrap(s: string, size: number, maxW: number, b = false): string[] {
    const out: string[] = [];
    for (const para of (s || "").split("\n")) {
      let cur = "";
      for (const w of para.split(" ")) {
        const t = cur ? cur + " " + w : w;
        if (this.width(t, size, b) <= maxW || !cur) cur = t;
        else { out.push(cur); cur = w; }
      }
      out.push(cur);
    }
    return out;
  }
  text(s: string, x: number, y: number, size = 9, opts: { bold?: boolean; color?: ReturnType<typeof rgb>; right?: boolean } = {}) {
    const t = this.safe(s), f = opts.bold ? this.bold : this.font;
    const dx = opts.right ? f.widthOfTextAtSize(t, size) : 0;
    this.page.drawText(t, { x: x - dx, y, size, font: f, color: opts.color || rgb(0, 0, 0) });
  }
  ensure(h: number) { if (this.y - h < 24 * MM) this.newPage(); }
}

function addrLines(p: Party): [string, boolean][] {
  return ([[p.name, true], [p.street, false], [[p.postcode, p.city].filter(Boolean).join(" "), false],
    [p.country !== "DE" ? p.country : "", false]] as [string, boolean][]).filter(([t]) => t);
}

export async function renderPdf(inv: Invoice, xml?: string, xmlName = "xrechnung.xml"): Promise<Uint8Array> {
  const w = new Writer();
  await w.init();
  const cur = inv.currency || "EUR", s = inv.seller, b = inv.buyer;
  const L = 20 * MM, R = A4[0] - 20 * MM;

  // header: seller block left, document type right
  let y = w.y;
  for (const [t, bold] of addrLines(s)) { w.text(t, L, y - 10, 9.5, { bold }); y -= 12.5; }
  w.wrap(TYPE_LABEL[inv.type_code] || "Rechnung / Invoice", 18, 75 * MM, true).forEach((t, i) => w.text(t, R, w.y - 18 - i * 21, 18, { bold: true, right: true }));
  w.y = Math.min(y, w.y - 40) - 10 * MM;

  // sender line + buyer address left, meta table right
  const top = w.y;
  const sellerLine = [s.name, s.street, [s.postcode, s.city].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
  y = top;
  w.text(sellerLine.slice(0, 110), L, y - 8, 7.5, { color: GREY });
  y -= 16;
  for (const [t, bold] of addrLines(b)) { w.text(t, L, y - 10, 9.5, { bold }); y -= 12.5; }
  const meta: [string, string][] = ([
    ["Rechnungsnr. / Invoice no.", inv.number], ["Datum / Date", date(inv.issue_date)],
    ["Leistungsdatum / Delivery", date(inv.delivery_date)],
    ["Leistungszeitraum / Period", [inv.period_start, inv.period_end].filter(Boolean).map(date).join(" – ")],
    ["Projektnr. / Project", inv.project_reference], ["Fällig / Due", date(inv.due_date)],
    ["Leitweg-ID / Buyer ref.", inv.buyer_reference], ["Bestellnr. / Order", inv.order_reference],
  ] as [string, string][]).filter(([, v]) => v);
  let my = top;
  const mx = L + 95 * MM;
  for (const [k, v] of meta) {
    w.text(k, mx, my - 8, 8, { color: GREY });
    const vl = w.wrap(v, 9.5, 37 * MM);
    vl.forEach((t, i) => w.text(t, mx + 38 * MM, my - 8 - i * 12, 9.5));
    my -= Math.max(12, vl.length * 12) + 2;
  }
  w.y = Math.min(y, my) - 8 * MM;

  if (inv.note) {
    for (const t of w.wrap(inv.note, 9.5, R - L)) { w.ensure(13); w.text(t, L, w.y - 10, 9.5); w.y -= 12.5; }
    w.y -= 4 * MM;
  }

  // positions table
  const cols = [10, 68, 22, 28, 14, 28].map((c) => c * MM);
  const colX = [L]; for (let i = 1; i < cols.length; i++) colX.push(colX[i - 1] + cols[i - 1]);
  const headerRow = () => {
    w.page.drawRectangle({ x: L, y: w.y - 14, width: R - L, height: 14, color: HEAD });
    const heads = ["Pos", "Bezeichnung / Item", "Menge / Qty", "Einzelpreis / Price", "USt", "Betrag / Amount"];
    heads.forEach((h, i) => (i >= 2 ? w.text(h, colX[i] + cols[i] - 3, w.y - 10, 7.5, { bold: true, right: true }) : w.text(h, colX[i] + 3, w.y - 10, 7.5, { bold: true })));
    w.y -= 14;
  };
  headerRow();
  inv.lines.forEach((ln, i) => {
    const nameLines = w.wrap(ln.name, 9, cols[1] - 6, true);
    const descLines = ln.description ? w.wrap(ln.description, 8, cols[1] - 6) : [];
    const h = 6 + nameLines.length * 11 + descLines.length * 10;
    if (w.y - h < 24 * MM) { w.newPage(); headerRow(); }
    const rate = EXEMPT.has(ln.vat_category) ? "0 %" : `${qty(ln.vat_rate)} %`;
    const cells = [String(i + 1), "", `${qty(ln.quantity)} ${UNIT_LABEL[ln.unit] || ln.unit}`, fmt(ln.unit_price, cur), rate, fmt(lineNet(ln), cur)];
    cells.forEach((c, k) => {
      if (k === 1) return;
      if (k >= 2) w.text(c, colX[k] + cols[k] - 3, w.y - 11, 9, { right: true }); else w.text(c, colX[k] + 3, w.y - 11, 9);
    });
    nameLines.forEach((t, k) => w.text(t, colX[1] + 3, w.y - 11 - k * 11, 9, { bold: true }));
    descLines.forEach((t, k) => w.text(t, colX[1] + 3, w.y - 11 - nameLines.length * 11 - k * 10, 8, { color: GREY }));
    w.y -= h;
    w.page.drawLine({ start: { x: L, y: w.y }, end: { x: R, y: w.y }, thickness: 0.4, color: LINE });
  });
  w.y -= 4 * MM;

  // totals
  const t = totals(inv);
  const tot: [string, string][] = [["Summe Positionen / Line total", fmt(t.net, cur)]];
  for (const a of inv.allowances) tot.push([(isCharge(a) ? "Zuschlag: " : "") + (a.reason || "Nachlass"), fmt(signedAllowance(a), cur)]);
  if (inv.allowances.length) tot.push(["Summe netto / Net total", fmt(t.tax_exclusive, cur)]);
  for (const g of taxBreakdown(inv))
    tot.push([g.cat === "S" ? `USt ${qty(g.rate.toString())} % auf ${fmt(g.base, cur)}` : `USt 0 % (${g.cat}) auf ${fmt(g.base, cur)}`, fmt(g.tax, cur)]);
  if (!t.prepaid.isZero()) {
    tot.push(["Rechnungsbetrag brutto / Invoice total", fmt(t.gross, cur)]);
    tot.push(["abzgl. erhaltene Zahlungen / Paid", fmt(t.prepaid.negated(), cur)]);
  }
  tot.push(["Zahlbetrag / Amount due", fmt(t.payable, cur)]);
  const tx = R - 110 * MM;
  tot.forEach(([k, v], i) => {
    const last = i === tot.length - 1;
    w.ensure(16);
    if (last) { w.page.drawLine({ start: { x: tx, y: w.y - 2 }, end: { x: R, y: w.y - 2 }, thickness: 0.8, color: rgb(0, 0, 0) }); w.y -= 3; }
    const size = last ? 10.5 : 9;
    w.text(k, tx + 3, w.y - 11, size, { bold: last });
    w.text(v, R - 3, w.y - 11, size, { bold: last, right: true });
    w.y -= last ? 15 : 13;
  });
  w.y -= 6 * MM;

  const para = (text: string) => {
    for (const l of w.wrap(text, 9.5, R - L)) { w.ensure(13); w.text(l, L, w.y - 10, 9.5); w.y -= 12.5; }
  };
  if (taxBreakdown(inv).some((g) => ["E", "AE", "K", "G", "O"].includes(g.cat)) && inv.exemption_reason) para(`Steuerbefreiung: ${inv.exemption_reason}`);
  if (inv.payment_terms) para(inv.payment_terms.replace(/#/g, " ").replace(/\s+/g, " ").trim());
  if (inv.iban) para("Bitte überweisen Sie auf / Please transfer to: IBAN " + inv.iban + (inv.bic ? `, BIC ${inv.bic}` : "") + (inv.account_name ? `, ${inv.account_name}` : ""));

  const footer = [s.name, s.vat_id ? `USt-IdNr. ${s.vat_id}` : "", s.tax_number ? `Steuernr. ${s.tax_number}` : "",
    s.contact_name, s.phone, s.contact_email || s.email].filter(Boolean).join(" · ");
  w.pages.forEach((p, i) => {
    w.page = p;
    w.text(footer.slice(0, 160), L, 12 * MM, 7.5, { color: GREY });
    w.text(`Seite / Page ${i + 1}`, R, 8 * MM, 7.5, { color: GREY, right: true });
  });

  w.doc.setTitle(`Rechnung ${inv.number}`);
  w.doc.setAuthor(s.name);
  w.doc.setSubject("XRechnung 3.0 (UBL)");
  w.doc.setProducer("xrechnung-validator-ui (pdf-lib)");
  if (xml) {
    await w.doc.attach(new TextEncoder().encode(xml), xmlName, {
      mimeType: "application/xml", description: "XRechnung 3.0 UBL invoice",
      creationDate: new Date(), modificationDate: new Date(),
    });
  }
  return w.doc.save();
}
