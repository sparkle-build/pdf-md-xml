"""Read UBL (Invoice/CreditNote, any CIUS) and UN/CEFACT CII invoices into the Invoice model."""
from __future__ import annotations

from lxml import etree

from .model import Allowance, Invoice, Line, Party

NS = {
    "cac": "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
    "cbc": "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
    "rsm": "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100",
    "ram": "urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100",
    "udt": "urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100",
}
UBL_ROOTS = {"urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
             "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"}


def kind(root: etree._Element) -> str | None:
    q = etree.QName(root)
    if q.namespace in UBL_ROOTS:
        return "ubl"
    if q.namespace == NS["rsm"] and q.localname == "CrossIndustryInvoice":
        return "cii"
    return None


def _t(el, path: str) -> str:
    return " ".join(el.xpath(f"string({path})", namespaces=NS).split()) if el is not None else ""


def _raw(el, path: str) -> str:
    """Text with line breaks kept (BR-DE-18 Skonto lines in payment terms are line-based)."""
    return el.xpath(f"string({path})", namespaces=NS).strip() if el is not None else ""


def _first(el, path):
    r = el.xpath(path, namespaces=NS)
    return r[0] if r else None


def _date102(s: str) -> str:
    s = s.strip()
    return f"{s[:4]}-{s[4:6]}-{s[6:8]}" if len(s) == 8 and s.isdigit() else s


# ----------------------------------------------------------------------------- UBL
def read_ubl(root: etree._Element) -> Invoice:
    inv = Invoice(
        number=_t(root, "cbc:ID"),
        issue_date=_t(root, "cbc:IssueDate"),
        due_date=_t(root, "cbc:DueDate") or _t(root, "cac:PaymentMeans/cbc:PaymentDueDate"),
        delivery_date=_t(root, "cac:Delivery/cbc:ActualDeliveryDate"),
        type_code=_t(root, "cbc:InvoiceTypeCode") or _t(root, "cbc:CreditNoteTypeCode") or "380",
        currency=_t(root, "cbc:DocumentCurrencyCode") or "EUR",
        buyer_reference=_t(root, "cbc:BuyerReference"),
        order_reference=_t(root, "cac:OrderReference/cbc:ID"),
        note=" ".join(root.xpath("cbc:Note/text()", namespaces=NS)).strip(),
        payment_terms=_raw(root, "cac:PaymentTerms/cbc:Note"),
        payment_means=_t(root, "cac:PaymentMeans/cbc:PaymentMeansCode") or "58",
        iban=_t(root, "cac:PaymentMeans/cac:PayeeFinancialAccount/cbc:ID"),
        bic=_t(root, "cac:PaymentMeans/cac:PayeeFinancialAccount/cac:FinancialInstitutionBranch/cbc:ID"),
        account_name=_t(root, "cac:PaymentMeans/cac:PayeeFinancialAccount/cbc:Name"),
        exemption_reason=_t(root, "cac:TaxTotal/cac:TaxSubtotal/cac:TaxCategory/cbc:TaxExemptionReason"),
        seller=_ubl_party(_first(root, "cac:AccountingSupplierParty/cac:Party")),
        buyer=_ubl_party(_first(root, "cac:AccountingCustomerParty/cac:Party")),
        period_start=_t(root, "cac:InvoicePeriod/cbc:StartDate"),
        period_end=_t(root, "cac:InvoicePeriod/cbc:EndDate"),
        project_reference=_t(root, "cac:ProjectReference/cbc:ID"),
        prepaid_amount=_t(root, "cac:LegalMonetaryTotal/cbc:PrepaidAmount"),
    )
    for ac in root.xpath("cac:AllowanceCharge", namespaces=NS):
        inv.allowances.append(Allowance(
            reason=_t(ac, "cbc:AllowanceChargeReason") or _t(ac, "cbc:AllowanceChargeReasonCode"),
            amount=_t(ac, "cbc:Amount") or "0", percent=_t(ac, "cbc:MultiplierFactorNumeric"),
            base=_t(ac, "cbc:BaseAmount"), vat_category=_t(ac, "cac:TaxCategory/cbc:ID") or "S",
            vat_rate=_t(ac, "cac:TaxCategory/cbc:Percent") or "0",
            charge="true" if _t(ac, "cbc:ChargeIndicator") == "true" else ""))
    for il in root.xpath("cac:InvoiceLine | cac:CreditNoteLine", namespaces=NS):
        qty = _first(il, "cbc:InvoicedQuantity | cbc:CreditedQuantity")
        price = _t(il, "cac:Price/cbc:PriceAmount")
        base = _t(il, "cac:Price/cbc:BaseQuantity")
        if base and base not in ("1", "1.0", "1.00"):
            from .model import dec
            price = str(dec(price) / dec(base))
        inv.lines.append(Line(
            name=_t(il, "cac:Item/cbc:Name"),
            description=_t(il, "cac:Item/cbc:Description"),
            quantity=(qty.text or "1").strip() if qty is not None else "1",
            unit=(qty.get("unitCode") if qty is not None else None) or "C62",
            unit_price=price or "0",
            vat_category=_t(il, "cac:Item/cac:ClassifiedTaxCategory/cbc:ID") or "S",
            vat_rate=_t(il, "cac:Item/cac:ClassifiedTaxCategory/cbc:Percent") or "0",
        ))
    return inv


def _ubl_party(p) -> Party:
    if p is None:
        return Party()
    vat = _t(p, "cac:PartyTaxScheme[cac:TaxScheme/cbc:ID='VAT']/cbc:CompanyID")
    fc = _t(p, "cac:PartyTaxScheme[cac:TaxScheme/cbc:ID!='VAT']/cbc:CompanyID")
    return Party(
        name=_t(p, "cac:PartyLegalEntity/cbc:RegistrationName") or _t(p, "cac:PartyName/cbc:Name"),
        street=_t(p, "cac:PostalAddress/cbc:StreetName"),
        city=_t(p, "cac:PostalAddress/cbc:CityName"),
        postcode=_t(p, "cac:PostalAddress/cbc:PostalZone"),
        country=_t(p, "cac:PostalAddress/cac:Country/cbc:IdentificationCode") or "DE",
        vat_id=vat, tax_number=fc,
        email=_t(p, "cbc:EndpointID"),
        contact_name=_t(p, "cac:Contact/cbc:Name"),
        phone=_t(p, "cac:Contact/cbc:Telephone"),
        contact_email=_t(p, "cac:Contact/cbc:ElectronicMail"),
    )


# ----------------------------------------------------------------------------- CII
def read_cii(root: etree._Element) -> Invoice:
    tx = _first(root, "rsm:SupplyChainTradeTransaction")
    agr = _first(tx, "ram:ApplicableHeaderTradeAgreement") if tx is not None else None
    stl = _first(tx, "ram:ApplicableHeaderTradeSettlement") if tx is not None else None
    pm = _first(stl, "ram:SpecifiedTradeSettlementPaymentMeans") if stl is not None else None
    inv = Invoice(
        number=_t(root, "rsm:ExchangedDocument/ram:ID"),
        issue_date=_date102(_t(root, "rsm:ExchangedDocument/ram:IssueDateTime/udt:DateTimeString")),
        type_code=_t(root, "rsm:ExchangedDocument/ram:TypeCode") or "380",
        note=" ".join(root.xpath("rsm:ExchangedDocument/ram:IncludedNote/ram:Content/text()", namespaces=NS)).strip(),
        buyer_reference=_t(agr, "ram:BuyerReference"),
        order_reference=_t(agr, "ram:BuyerOrderReferencedDocument/ram:IssuerAssignedID"),
        delivery_date=_date102(_t(tx, "ram:ApplicableHeaderTradeDelivery/ram:ActualDeliverySupplyChainEvent/"
                                      "ram:OccurrenceDateTime/udt:DateTimeString")),
        currency=_t(stl, "ram:InvoiceCurrencyCode") or "EUR",
        due_date=_date102(_t(stl, "ram:SpecifiedTradePaymentTerms/ram:DueDateDateTime/udt:DateTimeString")),
        payment_terms=_raw(stl, "ram:SpecifiedTradePaymentTerms/ram:Description"),
        payment_means=_t(pm, "ram:TypeCode") or "58",
        iban=_t(pm, "ram:PayeePartyCreditorFinancialAccount/ram:IBANID"),
        account_name=_t(pm, "ram:PayeePartyCreditorFinancialAccount/ram:AccountName"),
        bic=_t(pm, "ram:PayeeSpecifiedCreditorFinancialInstitution/ram:BICID"),
        exemption_reason=_t(stl, "ram:ApplicableTradeTax/ram:ExemptionReason"),
        seller=_cii_party(_first(agr, "ram:SellerTradeParty") if agr is not None else None),
        buyer=_cii_party(_first(agr, "ram:BuyerTradeParty") if agr is not None else None),
        period_start=_date102(_t(stl, "ram:BillingSpecifiedPeriod/ram:StartDateTime/udt:DateTimeString")),
        period_end=_date102(_t(stl, "ram:BillingSpecifiedPeriod/ram:EndDateTime/udt:DateTimeString")),
        project_reference=_t(agr, "ram:SpecifiedProcuringProject/ram:ID"),
        prepaid_amount=_t(stl, "ram:SpecifiedTradeSettlementHeaderMonetarySummation/ram:TotalPrepaidAmount"),
    )
    for ac in (stl.xpath("ram:SpecifiedTradeAllowanceCharge", namespaces=NS) if stl is not None else []):
        inv.allowances.append(Allowance(
            reason=_t(ac, "ram:Reason") or _t(ac, "ram:ReasonCode"),
            amount=_t(ac, "ram:ActualAmount") or "0", percent=_t(ac, "ram:CalculationPercent"),
            base=_t(ac, "ram:BasisAmount"), vat_category=_t(ac, "ram:CategoryTradeTax/ram:CategoryCode") or "S",
            vat_rate=_t(ac, "ram:CategoryTradeTax/ram:RateApplicablePercent") or "0",
            charge="true" if _t(ac, "ram:ChargeIndicator/udt:Indicator") == "true" else ""))
    for li in (tx.xpath("ram:IncludedSupplyChainTradeLineItem", namespaces=NS) if tx is not None else []):
        qty = _first(li, "ram:SpecifiedLineTradeDelivery/ram:BilledQuantity")
        inv.lines.append(Line(
            name=_t(li, "ram:SpecifiedTradeProduct/ram:Name"),
            description=_t(li, "ram:SpecifiedTradeProduct/ram:Description"),
            quantity=(qty.text or "1").strip() if qty is not None else "1",
            unit=(qty.get("unitCode") if qty is not None else None) or "C62",
            unit_price=_t(li, "ram:SpecifiedLineTradeAgreement/ram:NetPriceProductTradePrice/ram:ChargeAmount") or "0",
            vat_category=_t(li, "ram:SpecifiedLineTradeSettlement/ram:ApplicableTradeTax/ram:CategoryCode") or "S",
            vat_rate=_t(li, "ram:SpecifiedLineTradeSettlement/ram:ApplicableTradeTax/ram:RateApplicablePercent") or "0",
        ))
    return inv


def _cii_party(p) -> Party:
    if p is None:
        return Party()
    a = "ram:PostalTradeAddress/"
    c = "ram:DefinedTradeContact/"
    return Party(
        name=_t(p, "ram:Name"),
        street=_t(p, a + "ram:LineOne"),
        city=_t(p, a + "ram:CityName"),
        postcode=_t(p, a + "ram:PostcodeCode"),
        country=_t(p, a + "ram:CountryID") or "DE",
        vat_id=_t(p, "ram:SpecifiedTaxRegistration/ram:ID[@schemeID='VA']"),
        tax_number=_t(p, "ram:SpecifiedTaxRegistration/ram:ID[@schemeID='FC']"),
        email=_t(p, "ram:URIUniversalCommunication/ram:URIID"),
        contact_name=_t(p, c + "ram:PersonName"),
        phone=_t(p, c + "ram:TelephoneUniversalCommunication/ram:CompleteNumber"),
        contact_email=_t(p, c + "ram:EmailURIUniversalCommunication/ram:URIID"),
    )


def read_invoice_xml(root: etree._Element) -> Invoice | None:
    k = kind(root)
    return read_ubl(root) if k == "ubl" else read_cii(root) if k == "cii" else None
