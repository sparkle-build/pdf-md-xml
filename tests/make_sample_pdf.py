"""Regenerates the synthetic sample PDFs in samples/ (all content invented)."""
from pathlib import Path

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas


def plain_invoice(path):
    """A plain-text invoice in a foreign layout."""
    c=canvas.Canvas(str(path), pagesize=A4)
    y=800
    def L(t,x=60,dy=14):
        nonlocal y; c.drawString(x,y,t); y-=dy
    c.setFont("Helvetica-Bold",14); L("Nordlicht Software UG")
    c.setFont("Helvetica",10)
    L("Am Hafen 7"); L("24103 Kiel"); L("Tel: +49 431 998877"); L("buchhaltung@nordlicht.example"); y-=20
    L("Rechnungsempfänger:"); L("Landesamt für Digitales"); L("Behördenweg 12"); L("01067 Dresden"); y-=20
    c.setFont("Helvetica-Bold",13); L("RECHNUNG"); c.setFont("Helvetica",10)
    L("Rechnungsnummer: NL-2026-118"); L("Rechnungsdatum: 05.12.2026"); L("Leistungsdatum: 30.11.2026"); L("Leitweg-ID: 14-0815-42"); L("Fällig bis: 04.01.2027"); y-=16
    L("Pos Bezeichnung                     Menge   Einzelpreis   Gesamt")
    L("1 Softwarewartung November 12 Std 95,00 1.140,00")
    L("2 Lizenz Modul Export 1 Stk 450,00 450,00"); y-=10
    L("Summe netto 1.590,00 EUR"); L("USt 19 % 302,10 EUR"); L("Gesamtbetrag 1.892,10 EUR"); y-=16
    L("Zahlbar innerhalb von 30 Tagen ohne Abzug.")
    L("IBAN: DE75 5121 0800 1245 1261 99   BIC: SOGEDEFFXXX")
    L("USt-IdNr.: DE811569869   Steuernummer: 19/295/12345")
    c.save()


def construction_invoice(path):
    """Synthetic Schlussrechnung in a typical construction-software layout: labels and values in separate
    text boxes, overprinted 'bold' letterhead, numbered positions with sub-totals, a percentage discount,
    a table of prepayments and the VAT block. All names, numbers and IDs are invented."""
    c = canvas.Canvas(str(path), pagesize=A4)
    H = A4[1]

    def t(x, y, s, size=9, bold=False):
        c.setFont("Helvetica-Bold" if bold else "Helvetica", size)
        c.drawString(x, H - y, s)

    def r(x, y, s, size=9):
        c.setFont("Helvetica", size)
        c.drawRightString(x, H - y, s)

    for dx in (0, 0.2, 0.4):  # fake bold: same text printed three times, slightly shifted
        t(71 + dx, 40, "Holzbau Beispiel GmbH", 14)
    t(71, 55, "Zimmerei  Dachdeckerei")
    t(71, 118, "Holzbau Beispiel GmbH", 6); t(160, 118, "·", 6); t(170, 118, "Werkstraße 4", 6)
    t(215, 118, "·", 6); t(225, 118, "98765 Holzhausen", 6)
    t(365, 135, "Ansprechp.:"); t(420, 136, "Petra Probe")
    t(365, 146, "Telefon:"); t(420, 147, "0123/45678")
    t(71, 160, "Gemeinde Musterdorf"); t(365, 165, "Kurzzeichen: PP")
    t(71, 172, "Bauamt")
    t(71, 184, "z.Hd. Hr. Otto Normal")
    t(71, 196, "Rathausplatz 1")
    t(71, 208, "11111 Musterdorf")
    t(71, 260, "Schlussrechnung", 12, True); t(300, 261, "Rechnungsnr."); t(470, 261, "SR-2026/017")
    t(71, 296, "Bauvorhaben"); t(155, 298, "Neubau Carport Bauhof")
    t(71, 312, "Projektnr."); t(155, 314, "P-4711"); t(457, 312, "Seite:"); t(527, 312, "1")
    t(450, 324, "Datum:01.12.2026")
    t(394, 336, "Leistungs-Zeitraum:01.10.2026"); t(470, 348, "bis30.11.2026")
    t(77, 380, "Ordnungszahl"); t(298, 386, "Menge"); t(346, 386, "ME"); t(416, 380, "Preis"); t(489, 380, "Ges.Preis")
    y = 410
    items = [("1.01", "Pauschalpreis Baustelleneinrichtung", "1,000", "psch", "1.250,00", "1.250,00", []),
             ("1.02", "Holzkonstruktion Carport", "18,500", "m²", "212,40", "3.929,40", ["inkl. Montage und", "Befestigungsmittel"]),
             ("1.03", "Zimmerer Stundenlohn", "12,000", "Std", "58,50", "702,00", []),
             ("1.04", "Wegfall Rinnenheizung", "1,000", "psch", "-340,00", "-340,00", [])]
    for pos, name, q, me, p, tot, cont in items:
        t(77, y, "Wahr"); y += 8
        t(77, y, pos); y += 11
        t(128, y, name); r(345, y, q); t(350, y, me); r(450, y, p); r(530, y, tot); y += 11
        for line in cont:
            t(128, y, line); y += 11
        y += 6
    t(77, y, "1"); t(128, y, "Carport"); r(530, y, "5.541,40"); y += 20
    t(287, y, "Nettosumme in €"); r(530, y, "5.541,40"); y += 20
    t(173, y, "3 % Nachlass von 5.541,40 €  -"); r(530, y, "166,24"); y += 14
    t(173, y, "Nettosumme mit Vertragsbedingungen"); r(530, y, "5.375,16"); y += 24
    t(112, y, "Netto-Betrag"); t(203, y, "Steuersatz Bez."); t(284, y, "%-Satz"); t(393, y, "MwSt"); t(462, y, "Brutto-Betrag"); y += 12
    r(170, y, "5.375,16"); t(203, y, "Mehrwertsteuer"); t(292, y, "19,00"); r(420, y, "1.021,28"); r(530, y, "6.396,44"); y += 24
    t(180, y, "*Erhaltene Abschlagszahlungen / gestellte Rechnungen*"); y += 14
    t(77, y, "1"); t(107, y, "P-4711"); t(203, y, "15.11.2026"); r(330, y, "3.000,00"); t(352, y, "19,00"); r(450, y, "570,00"); r(530, y, "3.570,00"); y += 16
    t(89, y, "Summe Abschlagszahlungen"); r(330, y, "3.000,00"); r(450, y, "570,00"); r(530, y, "3.570,00"); y += 24
    t(287, y, "Zahlbetrag in €"); r(530, y, "2.826,44"); y += 24
    t(74, y, "Zahlung innerhalb 14 Tagen ohne Abzug")
    t(71, 805, "Steuernr. 123/456/78901"); t(220, 805, "USt-IdNr. DE999999999")
    t(71, 815, "IBAN DE02 1203 0000 0000 2020 51"); t(300, 815, "BIC BYLADEM1001")
    c.save()


if __name__ == "__main__":
    plain_invoice(Path(__file__).parent / "samples" / "scanned-style-invoice.pdf")
    construction_invoice(Path(__file__).parent / "samples" / "construction-final-invoice.pdf")
