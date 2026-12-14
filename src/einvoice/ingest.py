"""Turn an uploaded file (PDF, image, CSV, any XML) into the Invoice model.

Every path returns (invoice, notes, original_xml). `original_xml` is set when the upload already
was (or carried) a UBL/CII invoice, so the UI can validate it exactly as received.
Extraction from free text is heuristic: the UI shows the fields for review before export.
"""
from __future__ import annotations

import csv
import io
import re
from pathlib import Path

from lxml import etree

from .model import Invoice, Line, Party, dec
from .readers import kind, read_invoice_xml

# ---------------------------------------------------------------- field-name synonyms
# Keys are model paths; values are normalised header / tag / label names (lowercase, no separators).
FIELDS: dict[str, list[str]] = {
    "number": ["invoicenumber", "invoiceno", "invoiceid", "rechnungsnummer", "rechnungsnr", "rechnungnr", "belegnummer", "number", "id"],
    "issue_date": ["issuedate", "invoicedate", "date", "rechnungsdatum", "datum", "belegdatum"],
    "due_date": ["duedate", "paymentduedate", "faelligkeitsdatum", "fälligkeitsdatum", "faelligam", "zahlbarbis", "fällig", "faellig"],
    "delivery_date": ["deliverydate", "lieferdatum", "leistungsdatum"],
    "currency": ["currency", "currencycode", "waehrung", "währung"],
    "buyer_reference": ["buyerreference", "leitwegid", "leitweg", "käuferreferenz", "kaeuferreferenz", "reference"],
    "order_reference": ["orderreference", "ordernumber", "orderno", "bestellnummer", "bestellnr", "po", "ponumber"],
    "note": ["note", "notes", "bemerkung", "hinweis"],
    "payment_terms": ["paymentterms", "terms", "zahlungsbedingungen", "zahlungsziel"],
    "iban": ["iban", "accountiban"],
    "bic": ["bic", "swift"],
    "account_name": ["accountname", "kontoinhaber", "accountholder"],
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
}
LINE_FIELDS: dict[str, list[str]] = {
    "name": ["itemname", "item", "product", "productname", "description", "bezeichnung", "artikel", "leistung", "beschreibung", "position", "linename", "service", "name"],
    "quantity": ["quantity", "qty", "menge", "anzahl", "invoicedquantity", "billedquantity"],
    "unit": ["unit", "unitcode", "einheit", "uom"],
    "unit_price": ["unitprice", "price", "netprice", "preis", "einzelpreis", "stückpreis", "stueckpreis", "rate", "priceamount", "chargeamount"],
    "vat_rate": ["vatrate", "vat", "taxrate", "tax", "mwst", "ust", "steuersatz", "percent", "rateapplicablepercent"],
    "vat_category": ["vatcategory", "taxcategory", "steuerkategorie"],
    "line_total": ["linetotal", "total", "amount", "netamount", "gesamt", "betrag", "summe", "lineextensionamount"],
}
_LOOKUP = {syn: key for key, syns in FIELDS.items() for syn in syns}
_LINE_LOOKUP = {syn: key for key, syns in LINE_FIELDS.items() for syn in syns}
UNITS = {"stk": "H87", "stück": "H87", "stueck": "H87", "pcs": "H87", "piece": "H87", "pc": "H87", "h": "HUR", "std": "HUR",
         "stunde": "HUR", "stunden": "HUR", "hour": "HUR", "hours": "HUR", "hrs": "HUR", "tag": "DAY", "tage": "DAY",
         "day": "DAY", "days": "DAY", "kg": "KGM", "m": "MTR", "l": "LTR", "pauschal": "LS", "psch": "LS", "lump": "LS",
         "monat": "MON", "month": "MON", "x": "C62", "": "C62"}


def norm(s: str) -> str:
    return re.sub(r"[\s_\-\.:/#()]+", "", s.strip().lower())


def _set(inv: Invoice, key: str, value: str, overwrite: bool = False) -> None:
    value = (value or "").strip()
    if not value:
        return
    obj, attr = (getattr(inv, key.split(".")[0]), key.split(".")[1]) if "." in key else (inv, key)
    if overwrite or not getattr(obj, attr) or attr in ("country", "currency"):
        if key.endswith("date"):
            value = parse_date(value) or value
        setattr(obj, attr, value)


def _line_from(values: dict[str, str]) -> Line | None:
    if not values.get("name") and not values.get("unit_price") and not values.get("line_total"):
        return None
    qty = values.get("quantity") or "1"
    price = values.get("unit_price")
    if not price and values.get("line_total"):
        price = str(dec(values["line_total"]) / (dec(qty) or 1))
    unit = values.get("unit", "")
    return Line(name=values.get("name", "") or "Position", quantity=str(dec(qty)), unit=UNITS.get(unit.lower(), unit.upper() or "C62"),
                unit_price=str(dec(price)), vat_rate=str(dec(values.get("vat_rate") or "19")),
                vat_category=(values.get("vat_category") or "S").upper())


# ------------------------------------------------------------------------------ dates
_MONTHS = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}
_MONTHS.update({"mär": 3, "mrz": 3, "mai": 5, "okt": 10, "dez": 12, "januar": 1, "februar": 2, "märz": 3, "juni": 6, "juli": 7})


def parse_date(s: str) -> str | None:
    s = s.strip()
    if m := re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", s):
        y, mo, d = m.groups()
    elif m := re.search(r"(\d{1,2})[./](\d{1,2})[./](\d{2,4})", s):
        d, mo, y = m.groups()
        y = "20" + y if len(y) == 2 else y
    elif m := re.fullmatch(r"(\d{4})(\d{2})(\d{2})", s):
        y, mo, d = m.groups()
    elif m := re.search(r"(\d{1,2})\.?\s+([A-Za-zäÄ]{3,9})\.?\s+(\d{4})", s):
        d, name, y = m.groups()
        mo = _MONTHS.get(name.lower()) or _MONTHS.get(name.lower()[:3])
        if not mo:
            return None
    else:
        return None
    try:
        return f"{int(y):04d}-{int(mo):02d}-{int(d):02d}"
    except ValueError:
        return None


# ------------------------------------------------------------------------------- CSV
def from_csv(text: str) -> tuple[Invoice, list[str]]:
    dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t|") if text.strip() else csv.excel
    rows = [r for r in csv.reader(io.StringIO(text), dialect) if any(c.strip() for c in r)]
    inv, notes = Invoice(), []
    if not rows:
        return inv, ["The CSV file is empty."]
    if all(len(r) == 2 for r in rows) and not any(_LINE_LOOKUP.get(norm(c)) for c in rows[0][1:]):
        # key,value layout; repeated "item"/"quantity"/"price" keys start new lines
        current: dict[str, str] = {}
        for k, v in rows:
            n = norm(k)
            if n in _LOOKUP and n not in _LINE_LOOKUP:
                _set(inv, _LOOKUP[n], v)
            elif n in _LINE_LOOKUP:
                lk = _LINE_LOOKUP[n]
                if lk in current:
                    if (ln := _line_from(current)):
                        inv.lines.append(ln)
                    current = {}
                current[lk] = v
        if (ln := _line_from(current)):
            inv.lines.append(ln)
        notes.append("Read the CSV as key/value pairs.")
        return inv, notes
    header = [norm(h) for h in rows[0]]
    head_map, line_map, unknown = {}, {}, []
    for i, h in enumerate(header):
        if h in _LOOKUP and not (h in _LINE_LOOKUP and h in ("description", "name", "id", "number")):
            head_map[i] = _LOOKUP[h]
        if h in _LINE_LOOKUP:
            line_map[i] = _LINE_LOOKUP[h]
        if i not in head_map and i not in line_map:
            unknown.append(rows[0][i])
    for row in rows[1:]:
        for i, key in head_map.items():
            if i < len(row) and i not in line_map:
                _set(inv, key, row[i])
        if (ln := _line_from({key: row[i] for i, key in line_map.items() if i < len(row) and row[i].strip()})):
            inv.lines.append(ln)
    notes.append(f"Read {len(inv.lines)} line item(s) from {len(rows) - 1} CSV row(s).")
    if unknown:
        notes.append("Ignored CSV columns: " + ", ".join(unknown))
    return inv, notes


# ----------------------------------------------------------------------- generic XML
def from_generic_xml(root: etree._Element) -> tuple[Invoice, list[str]]:
    """Any XML: map leaf element/attribute names through the synonym table; repeated groups that
    contain a quantity or price become line items."""
    inv, notes, used = Invoice(), [], set()

    def leaf_values(el):
        out = {norm(etree.QName(k).localname): v for k, v in el.attrib.items()}
        for c in el.iter():
            if c is el or not isinstance(c.tag, str):
                continue
            if len(c) == 0 and (c.text or "").strip():
                out.setdefault(norm(etree.QName(c).localname), c.text.strip())
        return out

    # line items: elements whose direct leaf children include a quantity or price name
    for el in root.iter():
        if not isinstance(el.tag, str) or el is root:
            continue
        kids = {norm(etree.QName(c).localname): (c.text or "").strip() for c in el if isinstance(c.tag, str) and len(c) == 0}
        kids.update({norm(etree.QName(k).localname): v for k, v in el.attrib.items()})
        keys = {_LINE_LOOKUP[k] for k in kids if k in _LINE_LOOKUP}
        if {"quantity", "unit_price"} & keys and ({"name"} & keys or len(keys) >= 2) and not (used & set(el.iterancestors())):
            vals = {}
            for k, v in leaf_values(el).items():
                if k in _LINE_LOOKUP and v:
                    vals.setdefault(_LINE_LOOKUP[k], v)
            if (ln := _line_from(vals)):
                inv.lines.append(ln)
                used.add(el)
    # header fields: walk leaves outside line items, use parent names as context (seller/buyer)
    for el in root.iter():
        if not isinstance(el.tag, str) or len(el) or not (el.text or "").strip():
            continue
        if any(a in used for a in el.iterancestors()):
            continue
        tag = norm(etree.QName(el).localname)
        ctx = ""
        for a in el.iterancestors():
            an = norm(etree.QName(a).localname)
            if any(w in an for w in ("seller", "supplier", "vendor", "verkaeufer", "lieferant", "rechnungssteller")):
                ctx = "seller"; break
            if any(w in an for w in ("buyer", "customer", "client", "kaeufer", "kunde", "empfaenger", "billto")):
                ctx = "buyer"; break
        key = None
        if ctx and (ctx + tag) in _LOOKUP:
            key = _LOOKUP[ctx + tag]
        elif ctx and tag in ("name", "company", "firma", "registrationname"):
            key = f"{ctx}.name"
        elif ctx and tag in ("street", "streetname", "strasse", "straße", "address", "addressline", "lineone"):
            key = f"{ctx}.street"
        elif ctx and tag in ("city", "cityname", "ort", "stadt"):
            key = f"{ctx}.city"
        elif ctx and tag in ("zip", "postcode", "postalcode", "postalzone", "plz", "postcodecode"):
            key = f"{ctx}.postcode"
        elif ctx and tag in ("country", "countrycode", "land", "countryid", "identificationcode"):
            key = f"{ctx}.country"
        elif ctx and tag in ("email", "mail", "electronicmail", "endpointid"):
            key = f"{ctx}.email"
        elif ctx and tag in ("vatid", "vat", "ustid", "taxid", "companyid"):
            key = f"{ctx}.vat_id"
        elif tag in _LOOKUP and not (ctx == "" and tag in ("name",)):
            key = _LOOKUP[tag]
        if key:
            _set(inv, key, el.text)
    notes.append(f"Unknown XML vocabulary <{etree.QName(root).localname}>: mapped fields by element names "
                 f"({len(inv.lines)} line item(s)). Check the fields below.")
    return inv, notes


# ------------------------------------------------------------------------ free text
_AMOUNT = r"-?\d{1,3}(?:[.\s]\d{3})*(?:,\d{2})|-?\d+(?:[.,]\d{1,4})?"
_LABELS = {
    "number": r"(?:rechnungs?[- ]?(?:nummer|nr\.?)|invoice\s*(?:number|no\.?|#)|beleg(?:nummer|nr\.?))",
    "issue_date": r"(?:rechnungsdatum|invoice\s*date|datum|date(?:\s+of\s+issue)?)",
    "due_date": r"(?:f[äa]llig(?:keitsdatum|\s+am|\s+bis)?|zahlbar\s+bis|due\s*date|payment\s+due)",
    "delivery_date": r"(?:liefer(?:datum)?|leistungs(?:datum|zeitraum)|delivery\s*date|service\s*date)",
    "buyer_reference": r"(?:leitweg[- ]?id|buyer\s*reference|käuferreferenz|ihre\s+referenz|your\s+reference)",
    "order_reference": r"(?:bestell(?:nummer|nr\.?)|order\s*(?:number|no\.?)|po\s*(?:number|no\.?)?)",
}


def from_text(text: str) -> tuple[Invoice, list[str]]:
    """Heuristics for Docling Markdown / PDF text: labelled fields, IDs by pattern, a line-item table."""
    inv, notes = Invoice(), []
    plain = re.sub(r"[*_`#>]", "", text)
    flat = re.sub(r"\s*\|\s*", " | ", plain)
    for key, label in _LABELS.items():
        m = re.search(r"\b" + label + r"(?![A-Za-zäöü])\s*[:#]?\s*\|?\s*([A-Za-z0-9][\w\-/.]*(?:[ .][A-Za-zäÄ]{3,9}\.?\s+\d{4})?)", flat, re.I)
        if m:
            val = m.group(1).strip(" |")
            if key.endswith("date"):
                val = parse_date(val) or ""
            _set(inv, key, val)
    if m := re.search(r"\b([A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?)\b", plain):
        inv.iban = m.group(1).replace(" ", "")
    if m := re.search(r"(?:BIC|SWIFT)\s*[:]?\s*([A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b", plain):
        inv.bic = m.group(1)
    vats = re.findall(r"\b((?:DE|AT|FR|NL|BE|IT|ES|LU|PL|CZ|DK|SE|FI|IE|PT|CH)\s?\d[\d ]{7,11}\d)\b", plain)
    vats = [v.replace(" ", "") for v in vats if not v.replace(" ", "").startswith(inv.iban[:4] or "##")]
    if m := re.search(r"(?:USt[- .]?Id(?:Nr)?\.?|VAT\s*(?:ID|No\.?|Reg\.?\s*No\.?))\s*[:.]?\s*([A-Z]{2}(?:\s?[0-9A-Z]){8,12})\b", plain, re.I):
        inv.seller.vat_id = m.group(1).replace(" ", "")
    elif vats:
        inv.seller.vat_id = vats[0]
    if (others := [v for v in vats if v != inv.seller.vat_id]):
        inv.buyer.vat_id = others[0]
    if m := re.search(r"Steuer(?:nummer|nr\.?)\s*[:.]?\s*(\d{2,3}/\d{3,4}/\d{4,5}|\d{10,13})", plain, re.I):
        inv.seller.tax_number = m.group(1)
    if m := re.search(r"(?:Tel(?:efon)?\.?|Phone|Fon)\s*[:.]?\s*(\+?[\d ()/\-]{6,})", plain, re.I):
        inv.seller.phone = m.group(1).strip()
    emails = re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+", plain)
    if emails:
        inv.seller.email = inv.seller.contact_email = emails[0]
        if len(emails) > 1:
            inv.buyer.email = emails[1]
    if m := re.search(r"(?:EUR|USD|CHF|GBP)", plain):
        inv.currency = m.group(0)

    if m := re.search(r"^\s*((?:zahlbar|zahlungsziel|zahlungsbedingungen|payable|payment\s+terms)\b[^\n]{3,160})", plain, re.I | re.M):
        inv.payment_terms = m.group(1).strip(" |")
    _parties_from_text(plain, inv)
    inv.lines = _lines_from_markdown(text) or _lines_from_plain(plain)
    if m := re.search(r"(?:USt|MwSt|VAT|Umsatzsteuer)\.?\s*(\d{1,2}(?:[.,]\d+)?)\s*%", plain, re.I):
        for ln in inv.lines:
            if ln.vat_rate == "19" and not re.search(r"\b19\b", m.group(1)):
                ln.vat_rate = str(dec(m.group(1)))
    total = re.search(r"(?:gesamt(?:betrag)?|brutto(?:betrag)?|rechnungsbetrag|total\s*(?:amount|due)?|amount\s+due|zu\s+zahlen)"
                      r"[^\n\d-]{0,40}(" + _AMOUNT + ")", plain, re.I)
    if total:
        stated = dec(total.group(1))
        computed = inv.totals()["gross"]
        if inv.lines and stated and abs(stated - computed) > 0.02:
            notes.append(f"Total on the document is {stated}, line items add up to {computed} gross: check the lines.")
    if not inv.lines:
        notes.append("No line-item table found: add the positions by hand.")
    notes.append("Fields were extracted from text heuristically: review them before exporting.")
    return inv, notes


def _parties_from_text(text: str, inv: Invoice) -> None:
    lines = [l.strip(" |") for l in text.splitlines()]
    lines = [l for l in lines if l and not set(l) <= set("-|: ")]
    addr_re = re.compile(r"^(?:(?:D|DE|A|AT|CH)[- ])?(\d{4,5})\s+([A-ZÄÖÜa-zäöüß][\wäöüÄÖÜß .\-/()]+)$")
    hits = [i for i, l in enumerate(lines) if addr_re.match(l)]
    buyer_idx = next((i for i, l in enumerate(lines) if re.match(
        r"(?:rechnungs(?:empfänger|adresse)|bill(?:ed)?\s*to|invoice\s*to|kunde|customer|an)\b", l, re.I)), None)

    def fill(party: Party, i: int):
        pc, city = addr_re.match(lines[i]).groups()
        party.postcode, party.city = pc, city.strip()
        if i >= 1 and re.search(r"\d", lines[i - 1]) and not addr_re.match(lines[i - 1]):
            party.street = lines[i - 1]
            j = i - 2
        else:
            j = i - 1
        if j >= 0 and not party.name and len(lines[j]) < 80 and not re.search(r"rechnung|invoice", lines[j], re.I):
            party.name = re.sub(r"^(?:rechnungsempfänger|bill(?:ed)?\s*to|invoice\s*to|an)\s*:?\s*", "", lines[j], flags=re.I)

    if buyer_idx is not None:
        after = [i for i in hits if i > buyer_idx]
        before = [i for i in hits if i < buyer_idx]
        if after:
            fill(inv.buyer, after[0])
            if lines[after[0] - 2 if after[0] - 2 > buyer_idx else buyer_idx + 1] and not inv.buyer.name:
                inv.buyer.name = lines[buyer_idx + 1]
        if before:
            fill(inv.seller, before[0])
        elif len(after) > 1:
            fill(inv.seller, after[1])
    elif hits:
        fill(inv.seller, hits[0])
        if len(hits) > 1:
            fill(inv.buyer, hits[1])
    if not inv.seller.name and lines:
        inv.seller.name = lines[0][:80]


def _lines_from_markdown(md: str) -> list[Line]:
    rows = [[c.strip() for c in l.strip().strip("|").split("|")] for l in md.splitlines() if l.strip().startswith("|")]
    out: list[Line] = []
    header = None
    for r in rows:
        if all(set(c) <= set("-: ") for c in r):
            continue
        keys = [_LINE_LOOKUP.get(norm(re.sub(r"\(.*?\)|in\s+\w+|€|eur", "", c, flags=re.I))) for c in r]
        if header is None or (sum(k is not None for k in keys) >= 2 and not any(re.search(r"\d", c) for c in r)):
            if sum(k is not None for k in keys) >= 2:
                header = keys
            continue
        vals = {k: v for k, v in zip(header, r) if k and v}
        if not re.search(r"\d", vals.get("unit_price", "") + vals.get("line_total", "")):
            continue
        if re.search(r"summe|total|netto|brutto|mwst|ust|zwischensumme|subtotal", vals.get("name", ""), re.I):
            continue
        qty = vals.get("quantity", "")
        if m := re.match(r"\s*(" + _AMOUNT + r")\s*([A-Za-zäö.]*)", qty):
            vals["quantity"] = m.group(1)
            vals.setdefault("unit", m.group(2).rstrip("."))
        if (ln := _line_from(vals)):
            out.append(ln)
    return out


def _lines_from_plain(text: str) -> list[Line]:
    """Rows like 'Webdesign  10 Std  85,00  850,00' (name, qty [unit], unit price, total)."""
    out = []
    pat = re.compile(r"^(?:\d{1,3}\s+)?(?P<name>[A-Za-zÄÖÜäöüß][^\d\n]{2,}?)\s+(?P<qty>\d+(?:[.,]\d+)?)\s*(?P<unit>[A-Za-zä.]{0,8})\s+"
                     r"(?P<price>" + _AMOUNT + r")\s*(?:€|EUR)?\s+(?P<total>" + _AMOUNT + r")\s*(?:€|EUR)?$")
    for l in text.splitlines():
        m = pat.match(l.strip())
        if not m or re.search(r"summe|total|netto|brutto|mwst|ust", m["name"], re.I):
            continue
        qty, price, total = dec(m["qty"]), dec(m["price"]), dec(m["total"])
        if qty and abs(qty * price - total) <= _tol(total):
            out.append(_line_from({"name": m["name"].strip(), "quantity": m["qty"], "unit": m["unit"].rstrip("."),
                                   "unit_price": m["price"]}))
    return out


def _tol(total):
    return max(abs(total) * dec("0.01"), dec("0.05"))


# ------------------------------------------------------------------------------- PDF
def embedded_xml(pdf: bytes) -> tuple[str, bytes] | None:
    """ZUGFeRD / Factur-X / XRechnung-in-PDF attachments (and PDFs this tool made)."""
    from pypdf import PdfReader

    try:
        reader = PdfReader(io.BytesIO(pdf))
        atts = reader.attachments
    except Exception:
        return None
    for name, contents in atts.items():
        if name.lower().endswith(".xml"):
            for data in contents:
                try:
                    if kind(etree.fromstring(data, etree.XMLParser(resolve_entities=False, no_network=True))):
                        return name, data
                except etree.XMLSyntaxError:
                    continue
    return None


def docling_available() -> bool:
    import importlib.util

    return importlib.util.find_spec("docling") is not None


def pdf_text(path: Path, require_docling: bool = False) -> tuple[str, str]:
    """Docling Markdown when installed (layout + tables, OCR), else pypdf's plain text."""
    try:
        from docling.document_converter import DocumentConverter
    except ImportError:
        DocumentConverter = None
        if require_docling:
            raise RuntimeError("Docling is not installed in this environment (uv sync installs it).")
    if DocumentConverter is not None:
        global _converter
        if _converter is None:
            _converter = DocumentConverter()
        return _converter.convert(path).document.export_to_markdown(), "Docling"
    if path.suffix.lower() != ".pdf":
        raise RuntimeError("Images need Docling (OCR), which is not installed in this environment.")
    from pypdf import PdfReader

    return "\n".join(p.extract_text() or "" for p in PdfReader(str(path)).pages), "pypdf text (Docling not installed)"


_converter = None


# ---------------------------------------------------------------------------- entry
ENGINES = ("auto", "layout", "docling")


def ingest(path: Path, engine: str = "auto", extra: dict | None = None) -> tuple[Invoice, list[str], bytes | None]:
    """engine: "auto" (embedded XML, else text layer, else Docling), "layout" (text layer only) or
    "docling" (Docling Markdown even when the PDF has a text layer). `extra` receives the engine used and
    the text it read (Markdown for Docling), for display."""
    extra = extra if extra is not None else {}
    if engine not in ENGINES:
        raise ValueError(f"engine must be one of {ENGINES}")
    suffix = path.suffix.lower()
    data = path.read_bytes()
    if suffix == ".xml" or data.lstrip()[:5] == b"<?xml":
        root = etree.fromstring(data, etree.XMLParser(resolve_entities=False, no_network=True))
        if (inv := read_invoice_xml(root)) is not None:
            return inv, [f"Read a {kind(root).upper()} invoice ({etree.QName(root).localname})."], data
        inv, notes = from_generic_xml(root)
        return inv, notes, None
    if suffix in (".csv", ".tsv", ".txt"):
        text = data.decode("utf-8-sig", errors="replace")
        if suffix == ".txt":
            inv, notes = from_text(text)
        else:
            inv, notes = from_csv(text)
        return inv, notes, None
    if suffix == ".pdf":
        if (att := embedded_xml(data)):
            name, xml = att
            inv = read_invoice_xml(etree.fromstring(xml))
            return inv, [f"Used the e-invoice XML embedded in the PDF ({name})."], xml
    if suffix == ".pdf" and engine != "docling":
        from .pdflayout import from_layout, has_text_layer, layout_text

        if engine == "layout" or has_text_layer(path):
            inv, notes = from_layout(path)
            extra.update(engine="layout", text=layout_text(path))
            return inv, notes + ["Fields were read from the PDF's text layer: review them before exporting."], None
    if suffix in (".pdf", ".png", ".jpg", ".jpeg"):
        text, used = pdf_text(path, require_docling=engine == "docling")
        extra.update(engine="docling" if used == "Docling" else "pypdf", text=text)
        inv, notes = from_text(text)
        return inv, [f"Extracted text with {used}."] + notes, None
    raise ValueError(f"Unsupported file type {suffix or '(none)'}: use PDF, PNG/JPG, CSV or XML.")
