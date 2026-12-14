"""Field extraction for PDFs that have a text layer (not scans), using word positions.

Plain text extraction scrambles typical invoice layouts (label and value in separate text boxes, two-column
headers, overprinted "bold" text). Here the words are regrouped into visual rows by their y position and
into segments by x gaps, then:
  * labelled header fields are read row by row (Rechnungsnr., Datum, Leistungszeitraum, ...),
  * the sender line ("Firma · Straße 1 · 12345 Ort") and the address window give seller and buyer,
  * a line item is any row whose right-most amounts satisfy quantity x unit price = total,
  * discounts ("5 % Nachlass"), prepayments ("Summe Abschlagszahlungen") and the VAT rate are picked up from
    the totals block, and the stated amount due is compared with the recomputed one.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path

from .model import Allowance, Invoice, Line, dec, money

AMOUNT = re.compile(r"^[-−]?\d{1,3}(?:\.\d{3})*,\d{1,3}$|^[-−]?\d+,\d{1,3}$|^[-−]?\d{1,3}(?:,\d{3})*\.\d{2}$|^[-−]?\d+\.\d{2}$|^[-−]?\d+$")
DATE = re.compile(r"\d{1,2}\.\d{1,2}\.\d{2,4}|\d{4}-\d{2}-\d{2}")
POSTCODE_CITY = re.compile(r"(?:^|\s)(?:D-|DE-|A-|AT-|CH-)?(\d{5}|\d{4})\s+([A-ZÄÖÜ][\wäöüßÄÖÜ.\- ]+?)\s*$")
LEGAL_FORM = re.compile(r"\b(GmbH|AG|UG|KG|OHG|GbR|e\.\s?K\.|e\.V\.|mbH|Ltd\.?|Inc\.?|LLC|SE|S\.A\.|B\.V\.)\b")
UNITS = {"psch": "LS", "pauschal": "LS", "pausch": "LS", "lsch": "LS", "stk": "H87", "stück": "H87", "st": "H87",
         "pcs": "H87", "pc": "H87", "ang": "C62", "h": "HUR", "std": "HUR", "std.": "HUR", "stunden": "HUR",
         "hrs": "HUR", "hr": "HUR", "tag": "DAY", "tage": "DAY", "day": "DAY", "days": "DAY", "m": "MTR", "lfm": "MTR",
         "m²": "MTK", "m2": "MTK", "qm": "MTK", "m³": "MTQ", "m3": "MTQ", "cbm": "MTQ", "kg": "KGM", "t": "TNE",
         "l": "LTR", "km": "KMT", "monat": "MON", "mon": "MON", "month": "MON", "x": "C62", "einh": "C62", "ea": "H87"}
TOTAL_WORDS = re.compile(r"\b(?:\w*summe|gesamt\w*|total|netto\w*|brutto\w*|mwst|mehrwertsteuer|umsatzsteuer|ust|"
                         r"übertrag|uebertrag|zahlbetrag|rechnungsbetrag|nachlass|rabatt|skonto|abschlagszahlung\w*)\b", re.I)


@dataclass
class Row:
    page: int
    top: float
    words: list[tuple[float, float, str]]   # (x0, x1, text), sorted by x0
    width: float

    @property
    def text(self) -> str:
        return " ".join(w[2] for w in self.words)

    def segments(self, gap: float = 14) -> list[tuple[float, str]]:
        out: list[list] = []
        for x0, x1, t in self.words:
            if out and x0 - out[-1][1] <= gap and t != "·" and out[-1][2] != "·":
                out[-1][1] = x1
                out[-1][2] += " " + t
            else:
                out.append([x0, x1, t])
        return [(x0, t) for x0, _, t in out if t != "·"]

    def left(self, frac: float = 0.55) -> str:
        return " ".join(t for x0, _, t in self.words if x0 < self.width * frac and t != "·")


def read_rows(path: Path) -> list[Row]:
    import pdfplumber

    rows: list[Row] = []
    with pdfplumber.open(str(path)) as pdf:
        for pno, page in enumerate(pdf.pages):
            # fake-bold text is printed several times with tiny offsets; drop those copies
            page = page.dedupe_chars(tolerance=0.3)
            words = page.extract_words(x_tolerance=1.5, y_tolerance=2, use_text_flow=True)
            words.sort(key=lambda w: (w["top"], w["x0"]))
            buckets: list[list[dict]] = []
            for w in words:
                if buckets and abs(w["top"] - buckets[-1][0]["top"]) <= 3:
                    buckets[-1].append(w)
                else:
                    buckets.append([w])
            for b in buckets:
                b.sort(key=lambda w: w["x0"])
                kept: list[tuple[float, float, str]] = []
                for w in b:
                    if kept and w["x0"] < kept[-1][1] - 1:   # overlapping text box: keep the first
                        continue
                    if kept and w["text"] == kept[-1][2] and w["x0"] - kept[-1][1] < 40 \
                            and re.fullmatch(r"[^\W\d_]{3,}", w["text"]):  # repeated name from a duplicated text box
                        continue
                    kept.append((w["x0"], w["x1"], w["text"]))
                rows.append(Row(pno, b[0]["top"], kept, float(page.width)))
    return rows


def layout_text(path: Path) -> str:
    """The rows as the reader sees them (segments separated by ' | '), for display."""
    out, page = [], -1
    for r in read_rows(path):
        if r.page != page:
            page = r.page
            out.append(f"\n--- page {page + 1} ---")
        out.append(" | ".join(t for _, t in r.segments()))
    return "\n".join(out).strip()


def has_text_layer(path: Path) -> bool:
    try:
        rows = read_rows(path)
    except Exception:
        return False
    text = " ".join(r.text for r in rows[:200])
    return len(re.findall(r"[A-Za-zÄÖÜäöü]{3,}", text)) >= 15 and not text.startswith("Please wait")


# ------------------------------------------------------------------------------------------------ helpers
def _amounts(row: Row) -> list[tuple[float, Decimal, str]]:
    out = []
    for x0, _, t in row.words:
        tt = t.replace("−", "-").rstrip("€").strip()
        if AMOUNT.match(tt) and not DATE.fullmatch(tt):
            out.append((x0, dec(tt), tt))
    return out


def _date(s: str) -> str:
    from .ingest import parse_date
    return parse_date(s) or ""


def _label(rows: list[Row], pattern: str, value: str = r"(\S+)") -> str:
    rx = re.compile(r"(?:^|\s)(?:" + pattern + r")\s*[:#.]?\s*" + value, re.I)
    for r in rows:
        if m := rx.search(r.text):
            return m.group(1).strip(" :|")
    return ""


# ------------------------------------------------------------------------------------------------- parse
def from_layout(path: Path) -> tuple[Invoice, list[str]]:
    rows = read_rows(path)
    inv, notes = Invoice(), []
    full = "\n".join(r.text for r in rows)
    first = [r for r in rows if r.page == 0]

    # --- header fields
    inv.number = _label(rows, r"(?:rechnungs?[- ]?(?:nummer|nr\.?)|invoice\s*(?:number|no\.?|#)|beleg(?:nummer|nr\.?))",
                        r"([A-Za-z0-9][\w\-/.]*\d[\w\-/.]*)")
    inv.issue_date = _date(_label(rows, r"(?:rechnungsdatum|invoice\s*date|datum|date)", r"(" + DATE.pattern + ")"))
    inv.due_date = _date(_label(rows, r"(?:f[äa]llig(?:keitsdatum|\s+am|\s+bis)?|zahlbar\s+bis|due\s*date)", r"(" + DATE.pattern + ")"))
    if m := re.search(r"(?:leistungs-?\s*zeitraum|abrechnungszeitraum|zeitraum|period)\s*:?\s*(" + DATE.pattern + r")\s*"
                      r"(?:bis|-|–|to)\s*(" + DATE.pattern + ")", full, re.I):
        inv.period_start, inv.period_end = _date(m.group(1)), _date(m.group(2))
    inv.delivery_date = _date(_label(rows, r"(?:liefer|leistungs)datum|delivery\s*date", r"(" + DATE.pattern + ")"))
    inv.buyer_reference = _label(rows, r"(?:leitweg[- ]?id|buyer\s*reference|käuferreferenz|ihre\s+referenz)", r"([\w\-./]+)")
    inv.order_reference = _label(rows, r"(?:bestell(?:nummer|nr\.?)|auftrags?(?:nummer|nr\.?)|order\s*(?:number|no\.?))", r"([\w\-./]*\d[\w\-./]*)")
    inv.project_reference = _label(rows, r"(?:projekt(?:nummer|nr\.?)|project\s*(?:number|no\.?))", r"([\w\-./]*\d[\w\-./]*)")
    if bv := _label(rows, r"(?:bauvorhaben|objekt|projekt)\b", r"([^\d:][^:]{2,80}?)(?:\s{2,}|\s+(?:Seite|Datum)\b|$)"):
        bv = re.sub(r"^(.{4,}?)\s*\1$", r"\1", bv.strip())  # "Umbau X Umbau X" (duplicated text box)
        inv.note = f"Bauvorhaben: {bv}" if re.search(r"bauvorhaben", full, re.I) else bv
    if re.search(r"\bschlussrechnung\b", full, re.I):
        inv.type_code = "877" if not re.search(r"teilschlussrechnung", full, re.I) else "876"
    elif re.search(r"\babschlags(?:rechnung)?\b.*rechnung", full[:600], re.I):
        inv.type_code = "875"
    elif re.search(r"\bgutschrift|credit\s+note\b", full[:600], re.I):
        inv.type_code = "381"

    # --- identifiers anywhere
    if m := re.search(r"\b([A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?)\b", full):
        inv.iban = m.group(1).replace(" ", "")
    if m := re.search(r"(?:BIC|SWIFT)[^\n:]*:?\s*([A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b", full):
        inv.bic = m.group(1)
    if m := re.search(r"(?:USt[- .]?Id(?:Nr)?\.?|UST-ID|VAT\s*(?:ID|No\.?))\s*[:.]?\s*([A-Z]{2}(?:\s?[0-9A-Z]){8,12})\b", full, re.I):
        inv.seller.vat_id = m.group(1).replace(" ", "")
    if m := re.search(r"Steuer(?:nummer|nr\.?)\s*[:.]?\s*(\d{2,3}/\d{3,4}/\d{4,5}|\d{10,13})", full, re.I):
        inv.seller.tax_number = m.group(1)
    emails = re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+", "\n".join(r.text for r in first) or full)
    inv.seller.contact_name = _label(first, r"(?:ansprechp(?:artner|\.)?(?:in)?|kontakt|contact|sachbearbeiter(?:in)?)", r"([A-ZÄÖÜ][\w.\-]+(?:\s[A-ZÄÖÜ][\w.\-]+)?)")
    inv.seller.phone = _label(first, r"(?:tel(?:efon)?\.?|phone|fon)", r"(\+?[\d][\d ()/\-]{5,}\d)")
    if emails:
        inv.seller.email = inv.seller.contact_email = emails[0]
    if m := re.search(r"^\s*((?:zahlung|zahlbar|zahlungsziel|zahlungsbedingungen|payable|payment\s+terms)\b[^\n]{3,200})", full, re.I | re.M):
        inv.payment_terms = m.group(1).strip()

    _parties(first, inv)

    # --- line items
    inv.lines = _lines(rows)
    if rate := _vat_rate(rows):
        for ln in inv.lines:
            ln.vat_rate = str(rate)

    # --- totals block: discounts, prepayments, stated amount due
    net = money(sum((ln.net for ln in inv.lines), Decimal(0)))
    for r in rows:
        t = r.text
        if re.search(r"nachlass|rabatt|discount|preisnachlass", t, re.I) and not re.search(r"skonto", t, re.I):
            am = _amounts(r)
            if not am:
                continue
            pct = re.search(r"(\d+(?:[.,]\d+)?)\s*%", t)
            amount = abs(am[-1][1])
            base = next((a[1] for a in am[:-1] if abs(a[1] - net) <= Decimal("0.05")), None)
            inv.allowances.append(Allowance(reason=re.sub(r"\s+[-−]?\s*[\d.,]+\s*€?\s*$", "", t).replace("€", "").strip()[:80] or "Nachlass",
                                            amount=str(amount), percent=str(dec(pct.group(1))) if pct else "",
                                            base=str(base) if base is not None else "",
                                            vat_rate=inv.lines[0].vat_rate if inv.lines else "19"))
    for r in rows:
        if re.search(r"abschlagszahlung|anzahlung|vorauszahlung|bereits\s+(?:ge|be)zahlt|prepaid|paid\s+amount", r.text, re.I) \
                and re.search(r"summe|gesamt|total|abzüglich|abzgl|erhalten", r.text, re.I):
            vals = sorted({abs(a[1]) for a in _amounts(r) if abs(a[1]) >= 1}, reverse=True)
            if not vals:
                continue
            gross = next((v for v in vals if any(v == a + b for a in vals for b in vals if a != v and b != v)), vals[0])
            inv.prepaid_amount = str(gross)
            break

    computed = inv.totals()
    stated = None
    for r in rows:
        if re.search(r"zahlbetrag|zu\s+zahlen|amount\s+due|endbetrag|gesamtbetrag|rechnungsbetrag|total\s+due", r.text, re.I):
            if am := _amounts(r):
                stated = abs(am[-1][1])
    if inv.lines:
        notes.append(f"Read {len(inv.lines)} line item(s) from the PDF text layer (word positions).")
        if stated is not None and stated != computed["payable"]:
            notes.append(f"The document's amount due is {stated}, the recomputed one is {computed['payable']}: check lines, "
                         "discounts and prepayments.")
        elif stated is not None:
            notes.append(f"Amount due {stated} matches the document.")
    else:
        notes.append("No line items recognised: add the positions by hand.")
    return inv, notes


def _parties(rows: list[Row], inv: Invoice) -> None:
    """Sender line + address window on page 1."""
    sender_idx = None
    for i, r in enumerate(rows[:60]):
        segs = [t for x, t in r.segments() if x < r.width * 0.75]
        joined = " ".join(segs)
        if ("·" in r.text or "|" in r.text or len(segs) >= 3) and POSTCODE_CITY.search(joined) and len(joined) < 140:
            pc_seg = next((s for s in segs if POSTCODE_CITY.search(s)), None)
            m = POSTCODE_CITY.search(pc_seg)
            inv.seller.postcode, inv.seller.city = m.group(1), m.group(2).strip()
            before = pc_seg[:m.start()].strip()
            others = [s for s in segs if s is not pc_seg]
            if before:
                others.append(before)
            street = next((s for s in others if re.search(r"\d+\s?[a-zA-Z]?$", s) and not LEGAL_FORM.search(s)), "")
            m2 = re.search(r"([A-ZÄÖÜa-zäöüß][\wäöüß.\- ]*?\s\d+\s?[a-zA-Z]?)$", street)
            inv.seller.street = m2.group(1).strip() if m2 else street
            name = next((s for s in others if s != street and s is not before), "") or street[: len(street) - len(inv.seller.street)].strip()
            inv.seller.name = name.strip(" ·,")
            sender_idx = i
            break
    if not inv.seller.name:
        for r in rows[:15]:
            if LEGAL_FORM.search(r.left()):
                inv.seller.name = r.left()[:80]
                break

    # address blocks: consecutive left-column rows ending in "PLZ Ort" (below the sender line, if any)
    start = sender_idx + 1 if sender_idx is not None else 0
    blocks: list[list[str]] = []
    i = start
    while i < min(len(rows), start + 60) and len(blocks) < 2:
        m = POSTCODE_CITY.search(rows[i].left())
        if not m:
            i += 1
            continue
        block = [rows[i]]
        j = i - 1
        lower = start if not blocks else blocks[-1][0]
        while j >= lower and block[0].top - rows[j].top < 22:
            if rows[j].left():  # rows with only right-column text (Ansprechpartner …) are skipped
                block.insert(0, rows[j])
            j -= 1
        blocks.append((i + 1, [b.left() for b in block]))
        i += 1
    if sender_idx is None and blocks:
        # letterhead without a sender line: the block that carries the seller's name (or the first) is the seller
        if not inv.seller.name or any(inv.seller.name in t for t in blocks[0][1]):
            _fill_party(inv.seller, blocks[0][1])
            blocks = blocks[1:]
    if blocks:
        _fill_party(inv.buyer, blocks[0][1])


BUYER_MARK = re.compile(r"^(?:rechnungs(?:empfänger|adresse)|bill(?:ed)?\s*to|invoice\s*to|kunde|customer|an)\s*:?\s*", re.I)


def _fill_party(party, texts: list[str]) -> None:
    m = POSTCODE_CITY.search(texts[-1])
    party.postcode, party.city = m.group(1), m.group(2).strip()
    rest = [BUYER_MARK.sub("", t) for t in texts[:-1]]
    rest = [t for t in rest if t]
    street_i = next((k for k in range(len(rest) - 1, -1, -1) if re.search(r"\d+\s?[a-zA-Z]?$", rest[k])), None)
    if street_i is not None:
        party.street = rest[street_i]
        rest = rest[:street_i]
    name = [t for t in rest if not re.match(r"(?:z\.\s?H(?:d)?\.?|zu\s+Händen|Attn|c/o|Herrn?|Frau|Fr\.|Hr\.)\b", t, re.I)
            and not re.search(r"rechnung|invoice", t, re.I)]
    if name and not party.name:
        party.name = " ".join(name)[:120]


def _vat_rate(rows: list[Row]) -> Decimal | None:
    for r in rows:
        if re.search(r"mwst|mehrwertsteuer|umsatzsteuer|\bust\b|\bvat\b", r.text, re.I):
            if m := re.search(r"(\d{1,2}(?:[.,]\d{1,2})?)\s*%", r.text):
                return dec(m.group(1))
            for _, v, raw in _amounts(r):
                if v in (Decimal(19), Decimal(7), Decimal(0), Decimal(16), Decimal(5), Decimal(20), Decimal(10)) and "," in raw:
                    return v
    return None


def _lines(rows: list[Row]) -> list[Line]:
    out: list[Line] = []
    for i, r in enumerate(rows):
        if DATE.search(r.text):
            continue
        am = _amounts(r)
        if len(am) < 2:
            continue
        name_words = [w for w in r.words if w[0] < min(a[0] for a in am) and not AMOUNT.match(w[2])]
        name = " ".join(w[2] for w in name_words if w[2].lower().rstrip(".") not in UNITS)
        if TOTAL_WORDS.search(name):
            continue
        # quantity x price = total, total right-most
        total_x, total, _ = max(am, key=lambda a: a[0])
        found = None
        for qx, q, _ in am:
            for px, p, _ in am:
                if qx == px or total_x in (qx, px) or q == 0:
                    continue
                if abs(q * p - total) <= max(Decimal("0.011"), abs(total) * Decimal("0.0005")):
                    found = (q, p)
                    break
            if found:
                break
        if not found and len(am) == 2 and am[0][1] == am[1][1] and name:   # "Pauschale  500,00  500,00"
            found = (Decimal(1), total)
        if not found:
            continue
        q, p = found
        unit = next((UNITS[w[2].lower().rstrip(".")] for w in r.words if w[2].lower().rstrip(".") in UNITS), "C62")
        # continuation rows: text only, aligned with the description column
        x_name = name_words[0][0] if name_words else None
        k = i + 1
        while x_name is not None and k < len(rows) and rows[k].page == r.page and rows[k].top - rows[k - 1].top < 16:
            nxt = rows[k]
            if _amounts(nxt) or abs(nxt.words[0][0] - x_name) > 6:
                break
            name += " " + nxt.text
            k += 1
        name = re.sub(r"\s*/\s*$", "", name).strip()
        if q < 0 and p < 0:
            q, p = -q, -p
        out.append(Line(name=name or "Position", quantity=format(q.normalize(), "f"), unit=unit, unit_price=str(p)))
    return out
