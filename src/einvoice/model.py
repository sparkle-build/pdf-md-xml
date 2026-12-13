"""Invoice data model (the EN 16931 subset the converter fills) and the XRechnung 3.0 UBL writer/reader."""
from __future__ import annotations

from dataclasses import asdict, dataclass, field, fields
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from lxml import etree

XRECHNUNG_ID = "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0"
PEPPOL_PROFILE = "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0"
NS_INV = "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
NS_CAC = "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
NS_CBC = "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
UBL_NS = {"inv": NS_INV, "cac": NS_CAC, "cbc": NS_CBC}


@dataclass
class Party:
    name: str = ""            # BT-27 / BT-44
    street: str = ""          # BT-35 / BT-50
    city: str = ""            # BT-37 / BT-52
    postcode: str = ""        # BT-38 / BT-53
    country: str = "DE"       # BT-40 / BT-55
    vat_id: str = ""          # BT-31 / BT-48
    tax_number: str = ""      # BT-32 (seller only)
    email: str = ""           # BT-34 / BT-49 electronic address (scheme EM)
    contact_name: str = ""    # BT-41
    phone: str = ""           # BT-42
    contact_email: str = ""   # BT-43


@dataclass
class Line:
    name: str = ""            # BT-153
    quantity: str = "1"       # BT-129
    unit: str = "C62"         # BT-130 (UN/ECE Rec 20: C62 piece, HUR hour, DAY, KGM ...)
    unit_price: str = "0"     # BT-146 net
    vat_category: str = "S"   # BT-151
    vat_rate: str = "19"      # BT-152
    description: str = ""     # BT-154

    @property
    def net(self) -> Decimal:
        return money(dec(self.quantity) * dec(self.unit_price))


@dataclass
class Invoice:
    number: str = ""                  # BT-1
    issue_date: str = ""              # BT-2  YYYY-MM-DD
    due_date: str = ""                # BT-9
    delivery_date: str = ""           # BT-72
    type_code: str = "380"            # BT-3
    currency: str = "EUR"             # BT-5
    buyer_reference: str = ""         # BT-10 (Leitweg-ID for German public buyers)
    order_reference: str = ""         # BT-13
    note: str = ""                    # BT-22
    payment_terms: str = ""           # BT-20
    payment_means: str = "58"         # BT-81 (58 = SEPA credit transfer)
    iban: str = ""                    # BT-84
    bic: str = ""                     # BT-86
    account_name: str = ""            # BT-85
    exemption_reason: str = ""        # BT-120 (for E/AE/K/G/O categories)
    seller: Party = field(default_factory=Party)
    buyer: Party = field(default_factory=Party)
    lines: list[Line] = field(default_factory=list)

    # -- derived totals --------------------------------------------------
    def tax_breakdown(self) -> list[tuple[str, Decimal, Decimal, Decimal]]:
        groups: dict[tuple[str, Decimal], Decimal] = {}
        for ln in self.lines:
            rate = dec(ln.vat_rate) if ln.vat_category not in ("E", "AE", "K", "G", "O", "Z") else Decimal(0)
            key = (ln.vat_category or "S", rate)
            groups[key] = groups.get(key, Decimal(0)) + ln.net
        return [(cat, rate, base, money(base * rate / 100)) for (cat, rate), base in sorted(groups.items())]

    def totals(self) -> dict[str, Decimal]:
        net = sum((ln.net for ln in self.lines), Decimal(0))
        tax = sum((t[3] for t in self.tax_breakdown()), Decimal(0))
        return {"net": money(net), "tax": money(tax), "gross": money(net + tax)}

    # -- (de)serialisation for the UI ------------------------------------
    def to_dict(self) -> dict:
        d = asdict(self)
        d["totals"] = {k: str(v) for k, v in self.totals().items()}
        return d

    @classmethod
    def from_dict(cls, d: dict) -> "Invoice":
        def pick(klass, src):
            names = {f.name for f in fields(klass)}
            return {k: ("" if v is None else str(v)) for k, v in (src or {}).items() if k in names}
        inv = cls(**{k: v for k, v in pick(cls, d).items() if k not in ("seller", "buyer", "lines")})
        inv.seller = Party(**pick(Party, d.get("seller")))
        inv.buyer = Party(**pick(Party, d.get("buyer")))
        inv.lines = [Line(**pick(Line, ln)) for ln in d.get("lines") or []]
        return inv


def dec(v) -> Decimal:
    if isinstance(v, Decimal):
        return v
    s = str(v or "").strip().replace(" ", "").replace(" ", "").replace("€", "").replace("%", "")
    if not s:
        return Decimal(0)
    if "," in s and "." in s:  # 1.234,56 (de) or 1,234.56 (en)
        s = s.replace(".", "").replace(",", ".") if s.rfind(",") > s.rfind(".") else s.replace(",", "")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        return Decimal(s)
    except InvalidOperation:
        return Decimal(0)


def money(v: Decimal) -> Decimal:
    return v.quantize(Decimal("0.01"), ROUND_HALF_UP)


def num(v) -> str:
    """Decimal as plain string: at most what's needed, never exponent form."""
    return format(dec(v).normalize(), "f")


# ----------------------------------------------------------------------- UBL writer
def to_ubl(inv: Invoice) -> str:
    """Write an XRechnung 3.0 UBL Invoice. Element order follows the UBL 2.1 XSD sequences."""
    root = etree.Element(f"{{{NS_INV}}}Invoice", nsmap={None: NS_INV, "cac": NS_CAC, "cbc": NS_CBC})
    cur = inv.currency or "EUR"

    def cbc(parent, tag, text, **attrs):
        if text in (None, ""):
            return None
        e = etree.SubElement(parent, f"{{{NS_CBC}}}{tag}", **attrs)
        e.text = str(text)
        return e

    def cac(parent, tag):
        return etree.SubElement(parent, f"{{{NS_CAC}}}{tag}")

    def amt(parent, tag, value):
        return cbc(parent, tag, f"{money(value):.2f}", currencyID=cur)

    cbc(root, "CustomizationID", XRECHNUNG_ID)
    cbc(root, "ProfileID", PEPPOL_PROFILE)
    cbc(root, "ID", inv.number)
    cbc(root, "IssueDate", inv.issue_date)
    cbc(root, "DueDate", inv.due_date)
    cbc(root, "InvoiceTypeCode", inv.type_code or "380")
    cbc(root, "Note", inv.note)
    cbc(root, "DocumentCurrencyCode", cur)
    cbc(root, "BuyerReference", inv.buyer_reference)
    if inv.order_reference:
        cbc(cac(root, "OrderReference"), "ID", inv.order_reference)

    for role, p in (("AccountingSupplierParty", inv.seller), ("AccountingCustomerParty", inv.buyer)):
        party = cac(cac(root, role), "Party")
        cbc(party, "EndpointID", p.email, schemeID="EM")
        addr = cac(party, "PostalAddress")
        cbc(addr, "StreetName", p.street)
        cbc(addr, "CityName", p.city)
        cbc(addr, "PostalZone", p.postcode)
        cbc(cac(addr, "Country"), "IdentificationCode", (p.country or "DE").upper())
        if p.vat_id:
            ts = cac(party, "PartyTaxScheme")
            cbc(ts, "CompanyID", p.vat_id.replace(" ", ""))
            cbc(cac(ts, "TaxScheme"), "ID", "VAT")
        if role == "AccountingSupplierParty" and p.tax_number:
            ts = cac(party, "PartyTaxScheme")
            cbc(ts, "CompanyID", p.tax_number)
            cbc(cac(ts, "TaxScheme"), "ID", "FC")
        cbc(cac(party, "PartyLegalEntity"), "RegistrationName", p.name)
        if p.contact_name or p.phone or p.contact_email:
            c = cac(party, "Contact")
            cbc(c, "Name", p.contact_name)
            cbc(c, "Telephone", p.phone)
            cbc(c, "ElectronicMail", p.contact_email)

    if inv.delivery_date:
        cbc(cac(root, "Delivery"), "ActualDeliveryDate", inv.delivery_date)
    pm = cac(root, "PaymentMeans")
    cbc(pm, "PaymentMeansCode", inv.payment_means or "58")
    if inv.iban:
        acct = cac(pm, "PayeeFinancialAccount")
        cbc(acct, "ID", inv.iban.replace(" ", "").upper())
        cbc(acct, "Name", inv.account_name)
        if inv.bic:
            cbc(cac(acct, "FinancialInstitutionBranch"), "ID", inv.bic.replace(" ", "").upper())
    if inv.payment_terms:
        terms = inv.payment_terms.strip()
        if "#SKONTO#" in terms:  # BR-DE-18: each Skonto line must end with a line break
            terms += "\n"
        cbc(cac(root, "PaymentTerms"), "Note", terms)

    t = inv.totals()
    tt = cac(root, "TaxTotal")
    amt(tt, "TaxAmount", t["tax"])
    for cat, rate, base, tax in inv.tax_breakdown():
        st = cac(tt, "TaxSubtotal")
        amt(st, "TaxableAmount", base)
        amt(st, "TaxAmount", tax)
        tc = cac(st, "TaxCategory")
        cbc(tc, "ID", cat)
        cbc(tc, "Percent", num(rate))  # BR-DE-14 wants BT-119 even for category O
        if cat in ("E", "AE", "K", "G", "O"):
            cbc(tc, "TaxExemptionReason", inv.exemption_reason or _DEFAULT_EXEMPTION.get(cat))
        cbc(cac(tc, "TaxScheme"), "ID", "VAT")

    lmt = cac(root, "LegalMonetaryTotal")
    amt(lmt, "LineExtensionAmount", t["net"])
    amt(lmt, "TaxExclusiveAmount", t["net"])
    amt(lmt, "TaxInclusiveAmount", t["gross"])
    amt(lmt, "PayableAmount", t["gross"])

    for i, ln in enumerate(inv.lines, 1):
        il = cac(root, "InvoiceLine")
        cbc(il, "ID", str(i))
        cbc(il, "InvoicedQuantity", num(ln.quantity), unitCode=ln.unit or "C62")
        amt(il, "LineExtensionAmount", ln.net)
        item = cac(il, "Item")
        cbc(item, "Description", ln.description)
        cbc(item, "Name", ln.name)
        ctc = cac(item, "ClassifiedTaxCategory")
        cbc(ctc, "ID", ln.vat_category or "S")
        cat_rate = Decimal(0) if ln.vat_category in ("E", "AE", "K", "G", "O", "Z") else dec(ln.vat_rate)
        if ln.vat_category != "O":  # BR-O-05: no line rate for "not subject to VAT"
            cbc(ctc, "Percent", num(cat_rate))
        cbc(cac(ctc, "TaxScheme"), "ID", "VAT")
        cbc(cac(il, "Price"), "PriceAmount", num(ln.unit_price), currencyID=cur)

    etree.indent(root)
    return etree.tostring(root, xml_declaration=True, encoding="UTF-8").decode("utf-8")


_DEFAULT_EXEMPTION = {
    "E": "Steuerbefreit",
    "AE": "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge)",
    "K": "Innergemeinschaftliche Lieferung",
    "G": "Ausfuhrlieferung",
    "O": "Nicht steuerbar",
}
