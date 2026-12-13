"""Regenerates samples/scanned-style-invoice.pdf: a plain-text invoice in a foreign layout."""
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
c=canvas.Canvas(str(__import__("pathlib").Path(__file__).parent / "samples" / "scanned-style-invoice.pdf"),pagesize=A4)
y=800
def L(t,x=60,dy=14):
    global y; c.drawString(x,y,t); y-=dy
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
