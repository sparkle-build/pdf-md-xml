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
class Allowance:
    """Document-level allowance (BG-20) or, with charge="true", charge (BG-21)."""
    reason: str = ""          # BT-97 / BT-104
    amount: str = "0"         # BT-92 / BT-99
    percent: str = ""         # BT-94 / BT-101 (optional)
    base: str = ""            # BT-93 / BT-100 (optional)
    vat_category: str = "S"   # BT-95 / BT-102
    vat_rate: str = "19"      # BT-96 / BT-103
    charge: str = ""          # "true" for a charge

    @property
    def is_charge(self) -> bool:
        return str(self.charge).lower() in ("true", "1", "yes", "on")

    @property
    def signed(self) -> Decimal:
        a = money(abs(dec(self.amount)))
        return a if self.is_charge else -a


def _rate(cat: str, rate) -> Decimal:
    return Decimal(0) if cat in ("E", "AE", "K", "G", "O", "Z") else dec(rate)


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
    period_start: str = ""            # BT-73
    period_end: str = ""              # BT-74
    project_reference: str = ""       # BT-11
    prepaid_amount: str = ""          # BT-113 (e.g. Abschlagszahlungen)
    seller: Party = field(default_factory=Party)
    buyer: Party = field(default_factory=Party)
    lines: list[Line] = field(default_factory=list)
    allowances: list[Allowance] = field(default_factory=list)

    # -- derived totals --------------------------------------------------
    def tax_breakdown(self) -> list[tuple[str, Decimal, Decimal, Decimal]]:
        groups: dict[tuple[str, Decimal], Decimal] = {}
        for cat, rate, amount in [(ln.vat_category or "S", ln.vat_rate, ln.net) for ln in self.lines] + \
                [(a.vat_category or "S", a.vat_rate, a.signed) for a in self.allowances]:
            key = (cat, _rate(cat, rate))
            groups[key] = groups.get(key, Decimal(0)) + amount
        return [(cat, rate, base, money(base * rate / 100)) for (cat, rate), base in sorted(groups.items())]

    def totals(self) -> dict[str, Decimal]:
        net = money(sum((ln.net for ln in self.lines), Decimal(0)))
        allow = money(sum((-a.signed for a in self.allowances if not a.is_charge), Decimal(0)))
        charge = money(sum((a.signed for a in self.allowances if a.is_charge), Decimal(0)))
        excl = net - allow + charge
        tax = money(sum((t[3] for t in self.tax_breakdown()), Decimal(0)))
        prepaid = money(dec(self.prepaid_amount))
        return {"net": net, "allowances": allow, "charges": charge, "tax_exclusive": excl, "tax": tax,
                "gross": excl + tax, "prepaid": prepaid, "payable": excl + tax - prepaid}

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
        inv = cls(**{k: v for k, v in pick(cls, d).items() if k not in ("seller", "buyer", "lines", "allowances")})
        inv.allowances = [Allowance(**pick(Allowance, a)) for a in d.get("allowances") or []]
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
    if inv.period_start or inv.period_end:
        per = cac(root, "InvoicePeriod")
        cbc(per, "StartDate", inv.period_start)
        cbc(per, "EndDate", inv.period_end)
    if inv.order_reference:
        cbc(cac(root, "OrderReference"), "ID", inv.order_reference)
    if inv.project_reference:
        cbc(cac(root, "ProjectReference"), "ID", inv.project_reference)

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

    for a in inv.allowances:
        ac = cac(root, "AllowanceCharge")
        cbc(ac, "ChargeIndicator", "true" if a.is_charge else "false")
        cbc(ac, "AllowanceChargeReason", a.reason or ("Zuschlag" if a.is_charge else "Nachlass"))
        amount = money(abs(dec(a.amount)))
        pct, base = dec(a.percent), money(abs(dec(a.base)))
        consistent = pct and base and money(base * pct / 100) == amount
        if consistent:
            cbc(ac, "MultiplierFactorNumeric", num(pct))
        amt(ac, "Amount", amount)
        if consistent:
            amt(ac, "BaseAmount", base)
        tc = cac(ac, "TaxCategory")
        cbc(tc, "ID", a.vat_category or "S")
        cbc(tc, "Percent", num(_rate(a.vat_category, a.vat_rate)))
        cbc(cac(tc, "TaxScheme"), "ID", "VAT")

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
    amt(lmt, "TaxExclusiveAmount", t["tax_exclusive"])
    amt(lmt, "TaxInclusiveAmount", t["gross"])
    if any(not a.is_charge for a in inv.allowances):
        amt(lmt, "AllowanceTotalAmount", t["allowances"])
    if any(a.is_charge for a in inv.allowances):
        amt(lmt, "ChargeTotalAmount", t["charges"])
    if t["prepaid"]:
        amt(lmt, "PrepaidAmount", t["prepaid"])
    amt(lmt, "PayableAmount", t["payable"])

    for i, ln in enumerate(inv.lines, 1):
        il = cac(root, "InvoiceLine")
        cbc(il, "ID", str(i))
        qty, price = dec(ln.quantity), dec(ln.unit_price)
        if price < 0:  # BR-27: item price must not be negative; a credit position gets a negative quantity
            qty, price = -qty, -price
        cbc(il, "InvoicedQuantity", num(qty), unitCode=ln.unit or "C62")
        amt(il, "LineExtensionAmount", ln.net)
        item = cac(il, "Item")
        cbc(item, "Description", ln.description)
        cbc(item, "Name", ln.name)
        ctc = cac(item, "ClassifiedTaxCategory")
        cbc(ctc, "ID", ln.vat_category or "S")
        cat_rate = _rate(ln.vat_category, ln.vat_rate)
        if ln.vat_category != "O":  # BR-O-05: no line rate for "not subject to VAT"
            cbc(ctc, "Percent", num(cat_rate))
        cbc(cac(ctc, "TaxScheme"), "ID", "VAT")
        cbc(cac(il, "Price"), "PriceAmount", num(price), currencyID=cur)

    etree.indent(root)
    return etree.tostring(root, xml_declaration=True, encoding="UTF-8").decode("utf-8")


_DEFAULT_EXEMPTION = {
    "E": "Steuerbefreit",
    "AE": "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge)",
    "K": "Innergemeinschaftliche Lieferung",
    "G": "Ausfuhrlieferung",
    "O": "Nicht steuerbar",
}
