"""Invoice model -> human-readable PDF, with the XRechnung XML attached inside it.

The attachment makes the PDF round-trip (uploading it again reads the exact XML back). It is a plain
PDF attachment, not a PDF/A-3 ZUGFeRD/Factur-X container.
"""
from __future__ import annotations

import io
from decimal import Decimal
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from .model import Invoice, Party, dec, money

UNIT_LABEL = {"C62": "Stk", "H87": "Stk", "HUR": "Std", "DAY": "Tag", "KGM": "kg", "MTR": "m", "LTR": "l",
              "LS": "psch", "MON": "Monat", "XPP": "Stk",
              "MTK": "m²", "MTQ": "m³", "TNE": "t", "KMT": "km"}
TYPE_LABEL = {"380": "Rechnung / Invoice", "381": "Gutschrift / Credit note", "384": "Korrekturrechnung / Corrected invoice",
              "326": "Teilrechnung / Partial invoice", "875": "Abschlagsrechnung (Bau)", "876": "Teilschlussrechnung (Bau)",
              "877": "Schlussrechnung (Bau) / Final invoice"}


def _fmt(v, cur: str = "") -> str:
    d = money(dec(v))
    s = f"{d:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")
    return f"{s} {cur}".strip()


def _qty(v) -> str:
    d = dec(v).normalize()
    s = format(d, "f")
    return s.replace(".", ",")


def _date(iso: str) -> str:
    y, _, rest = iso.partition("-")
    m, _, d = rest.partition("-")
    return f"{d}.{m}.{y}" if len(y) == 4 and m and d else iso


def _addr(p: Party) -> str:
    parts = [f"<b>{escape(p.name)}</b>" if p.name else "", escape(p.street),
             escape(" ".join(x for x in (p.postcode, p.city) if x)), escape(p.country if p.country != "DE" else "")]
    return "<br/>".join(x for x in parts if x)


def render_pdf(inv: Invoice, xml: str | None = None, xml_name: str = "xrechnung.xml") -> bytes:
    buf = io.BytesIO()
    ss = getSampleStyleSheet()
    small = ParagraphStyle("small", parent=ss["Normal"], fontSize=8, leading=10, textColor=colors.HexColor("#555555"))
    normal = ParagraphStyle("n", parent=ss["Normal"], fontSize=9.5, leading=12.5)
    right = ParagraphStyle("r", parent=normal, alignment=2)
    title = ParagraphStyle("t", parent=ss["Title"], alignment=0, fontSize=18, spaceAfter=2)
    cur = inv.currency or "EUR"
    s, b = inv.seller, inv.buyer
    story = []

    seller_line = " · ".join(x for x in (s.name, s.street, " ".join(x for x in (s.postcode, s.city) if x)) if x)
    head = Table([[Paragraph(_addr(s), normal), Paragraph(escape(TYPE_LABEL.get(inv.type_code, "Rechnung / Invoice")), title)]],
                 colWidths=[95 * mm, 75 * mm])
    head.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("ALIGN", (1, 0), (1, 0), "RIGHT")]))
    story += [head, Spacer(0, 10 * mm)]

    meta_rows = [("Rechnungsnr. / Invoice no.", inv.number), ("Datum / Date", _date(inv.issue_date)),
                 ("Leistungsdatum / Delivery", _date(inv.delivery_date)),
                 ("Leistungszeitraum / Period", " – ".join(_date(x) for x in (inv.period_start, inv.period_end) if x)),
                 ("Projektnr. / Project", inv.project_reference), ("Fällig / Due", _date(inv.due_date)),
                 ("Leitweg-ID / Buyer ref.", inv.buyer_reference), ("Bestellnr. / Order", inv.order_reference)]
    meta = Table([[Paragraph(k, small), Paragraph(escape(v), normal)] for k, v in meta_rows if v] or [[""]],
                 colWidths=[38 * mm, 37 * mm])
    meta.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("BOTTOMPADDING", (0, 0), (-1, -1), 1),
                              ("TOPPADDING", (0, 0), (-1, -1), 1)]))
    addr = Table([[Paragraph(escape(seller_line), small)], [Paragraph(_addr(b), normal)]])
    block = Table([[addr, meta]], colWidths=[95 * mm, 75 * mm])
    block.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
    story += [block, Spacer(0, 8 * mm)]

    if inv.note:
        story += [Paragraph(escape(inv.note), normal), Spacer(0, 4 * mm)]

    rows = [["Pos", "Bezeichnung / Item", "Menge / Qty", "Einzelpreis / Price", "USt", "Betrag / Amount"]]
    for i, ln in enumerate(inv.lines, 1):
        name = f"<b>{escape(ln.name)}</b>" + (f"<br/><font size=8>{escape(ln.description)}</font>" if ln.description else "")
        rate = "0 %" if ln.vat_category in ("E", "AE", "K", "G", "O", "Z") else f"{_qty(ln.vat_rate)} %"
        rows.append([str(i), Paragraph(name, normal), f"{_qty(ln.quantity)} {UNIT_LABEL.get(ln.unit, ln.unit)}",
                     _fmt(ln.unit_price, cur), rate, _fmt(ln.net, cur)])
    tbl = Table(rows, colWidths=[10 * mm, 68 * mm, 22 * mm, 28 * mm, 14 * mm, 28 * mm], repeatRows=1)
    tbl.setStyle(TableStyle([
        ("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 8.5), ("FONT", (0, 1), (-1, -1), "Helvetica", 9),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eef1f5")),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, colors.HexColor("#d5dae1")),
        ("ALIGN", (2, 0), (-1, -1), "RIGHT"), ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    story += [tbl, Spacer(0, 4 * mm)]

    t = inv.totals()
    tot = [["Summe Positionen / Line total", _fmt(t["net"], cur)]]
    for a in inv.allowances:
        tot.append([("Zuschlag: " if a.is_charge else "") + (a.reason or "Nachlass"), _fmt(a.signed, cur)])
    if inv.allowances:
        tot.append(["Summe netto / Net total", _fmt(t["tax_exclusive"], cur)])
    for cat, rate, base, tax in inv.tax_breakdown():
        label = f"USt {_qty(rate)} % auf {_fmt(base, cur)}" if cat == "S" else f"USt 0 % ({cat}) auf {_fmt(base, cur)}"
        tot.append([label, _fmt(tax, cur)])
    if t["prepaid"]:
        tot.append(["Rechnungsbetrag brutto / Invoice total", _fmt(t["gross"], cur)])
        tot.append(["abzgl. erhaltene Zahlungen / Paid", _fmt(-t["prepaid"], cur)])
    tot.append(["Zahlbetrag / Amount due", _fmt(t["payable"], cur)])
    tt = Table(tot, colWidths=[80 * mm, 30 * mm], hAlign="RIGHT")
    tt.setStyle(TableStyle([("ALIGN", (1, 0), (1, -1), "RIGHT"), ("FONT", (0, 0), (-1, -1), "Helvetica", 9),
                            ("FONT", (0, -1), (-1, -1), "Helvetica-Bold", 10.5),
                            ("LINEABOVE", (0, -1), (-1, -1), 0.8, colors.black)]))
    story += [tt, Spacer(0, 6 * mm)]

    if any(c in ("E", "AE", "K", "G", "O") for c, *_ in inv.tax_breakdown()) and inv.exemption_reason:
        story.append(Paragraph(f"Steuerbefreiung: {escape(inv.exemption_reason)}", normal))
    pay = []
    if inv.payment_terms:
        pay.append(escape(inv.payment_terms))
    if inv.iban:
        pay.append("Bitte überweisen Sie auf / Please transfer to: IBAN " + escape(inv.iban)
                   + (f", BIC {escape(inv.bic)}" if inv.bic else "") + (f", {escape(inv.account_name)}" if inv.account_name else ""))
    if pay:
        story.append(Paragraph("<br/>".join(pay), normal))

    footer = " · ".join(x for x in (
        s.name, f"USt-IdNr. {s.vat_id}" if s.vat_id else "", f"Steuernr. {s.tax_number}" if s.tax_number else "",
        s.contact_name, s.phone, s.contact_email or s.email) if x)

    def on_page(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(colors.HexColor("#666666"))
        canvas.drawString(20 * mm, 12 * mm, footer[:160])
        canvas.drawRightString(190 * mm, 8 * mm, f"Seite / Page {doc.page}")
        canvas.restoreState()

    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=20 * mm, rightMargin=20 * mm, topMargin=18 * mm, bottomMargin=22 * mm,
                            title=f"Rechnung {inv.number}", author=s.name, subject="XRechnung 3.0 (UBL)")
    doc.build(story, onFirstPage=on_page, onLaterPages=on_page)
    pdf = buf.getvalue()
    return attach_xml(pdf, xml, xml_name) if xml else pdf


def attach_xml(pdf: bytes, xml: str, name: str) -> bytes:
    from pypdf import PdfReader, PdfWriter

    w = PdfWriter(clone_from=PdfReader(io.BytesIO(pdf)))
    w.add_attachment(name, xml.encode("utf-8"))
    out = io.BytesIO()
    w.write(out)
    return out.getvalue()
