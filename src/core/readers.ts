// UBL (Invoice/CreditNote, any CIUS) and UN/CEFACT CII -> Invoice model.
import { type Invoice, type Party, allowance, invoice, line, party } from "./model";
import { dec } from "./num";
import { NS, first, nodes, raw, text } from "./xml";

export type Kind = "ubl" | "cii";

export function kind(root: Element): Kind | null {
  if (root.namespaceURI === NS.inv || root.namespaceURI === NS.cn) return "ubl";
  if (root.namespaceURI === NS.rsm && root.localName === "CrossIndustryInvoice") return "cii";
  return null;
}

const date102 = (s: string) => (/^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s);

export function readUbl(root: Element): Invoice {
  const inv = invoice({
    number: text(root, "cbc:ID"), issue_date: text(root, "cbc:IssueDate"),
    due_date: text(root, "cbc:DueDate") || text(root, "cac:PaymentMeans/cbc:PaymentDueDate"),
    delivery_date: text(root, "cac:Delivery/cbc:ActualDeliveryDate"),
    type_code: text(root, "cbc:InvoiceTypeCode") || text(root, "cbc:CreditNoteTypeCode") || "380",
    currency: text(root, "cbc:DocumentCurrencyCode") || "EUR", buyer_reference: text(root, "cbc:BuyerReference"),
    order_reference: text(root, "cac:OrderReference/cbc:ID"), project_reference: text(root, "cac:ProjectReference/cbc:ID"),
    note: nodes(root, "cbc:Note").map((n) => n.textContent || "").join(" ").trim(),
    payment_terms: raw(root, "cac:PaymentTerms/cbc:Note"),
    payment_means: text(root, "cac:PaymentMeans/cbc:PaymentMeansCode") || "58",
    iban: text(root, "cac:PaymentMeans/cac:PayeeFinancialAccount/cbc:ID"),
    bic: text(root, "cac:PaymentMeans/cac:PayeeFinancialAccount/cac:FinancialInstitutionBranch/cbc:ID"),
    account_name: text(root, "cac:PaymentMeans/cac:PayeeFinancialAccount/cbc:Name"),
    exemption_reason: text(root, "cac:TaxTotal/cac:TaxSubtotal/cac:TaxCategory/cbc:TaxExemptionReason"),
    period_start: text(root, "cac:InvoicePeriod/cbc:StartDate"), period_end: text(root, "cac:InvoicePeriod/cbc:EndDate"),
    prepaid_amount: text(root, "cac:LegalMonetaryTotal/cbc:PrepaidAmount"),
  });
  inv.seller = ublParty(first(root, "cac:AccountingSupplierParty/cac:Party"));
  inv.buyer = ublParty(first(root, "cac:AccountingCustomerParty/cac:Party"));
  inv.allowances = nodes(root, "cac:AllowanceCharge").map((ac) => allowance({
    reason: text(ac, "cbc:AllowanceChargeReason") || text(ac, "cbc:AllowanceChargeReasonCode"),
    amount: text(ac, "cbc:Amount") || "0", percent: text(ac, "cbc:MultiplierFactorNumeric"), base: text(ac, "cbc:BaseAmount"),
    vat_category: text(ac, "cac:TaxCategory/cbc:ID") || "S", vat_rate: text(ac, "cac:TaxCategory/cbc:Percent") || "0",
    charge: text(ac, "cbc:ChargeIndicator") === "true" ? "true" : "",
  }));
  inv.lines = nodes(root, "cac:InvoiceLine | cac:CreditNoteLine").map((il) => {
    const qty = first(il, "cbc:InvoicedQuantity | cbc:CreditedQuantity");
    let price = text(il, "cac:Price/cbc:PriceAmount");
    const base = text(il, "cac:Price/cbc:BaseQuantity");
    if (base && !dec(base).equals(1)) price = dec(price).dividedBy(dec(base)).toString();
    return line({
      name: text(il, "cac:Item/cbc:Name"), description: text(il, "cac:Item/cbc:Description"),
      quantity: (qty?.textContent || "1").trim(), unit: qty?.getAttribute("unitCode") || "C62", unit_price: price || "0",
      vat_category: text(il, "cac:Item/cac:ClassifiedTaxCategory/cbc:ID") || "S",
      vat_rate: text(il, "cac:Item/cac:ClassifiedTaxCategory/cbc:Percent") || "0",
    });
  });
  return inv;
}

function ublParty(p: Element | null): Party {
  if (!p) return party();
  return party({
    name: text(p, "cac:PartyLegalEntity/cbc:RegistrationName") || text(p, "cac:PartyName/cbc:Name"),
    street: text(p, "cac:PostalAddress/cbc:StreetName"), city: text(p, "cac:PostalAddress/cbc:CityName"),
    postcode: text(p, "cac:PostalAddress/cbc:PostalZone"),
    country: text(p, "cac:PostalAddress/cac:Country/cbc:IdentificationCode") || "DE",
    vat_id: text(p, "cac:PartyTaxScheme[cac:TaxScheme/cbc:ID='VAT']/cbc:CompanyID"),
    tax_number: text(p, "cac:PartyTaxScheme[cac:TaxScheme/cbc:ID!='VAT']/cbc:CompanyID"),
    email: text(p, "cbc:EndpointID"), contact_name: text(p, "cac:Contact/cbc:Name"),
    phone: text(p, "cac:Contact/cbc:Telephone"), contact_email: text(p, "cac:Contact/cbc:ElectronicMail"),
  });
}

export function readCii(root: Element): Invoice {
  const tx = first(root, "rsm:SupplyChainTradeTransaction");
  const agr = first(tx, "ram:ApplicableHeaderTradeAgreement");
  const stl = first(tx, "ram:ApplicableHeaderTradeSettlement");
  const pm = first(stl, "ram:SpecifiedTradeSettlementPaymentMeans");
  const inv = invoice({
    number: text(root, "rsm:ExchangedDocument/ram:ID"),
    issue_date: date102(text(root, "rsm:ExchangedDocument/ram:IssueDateTime/udt:DateTimeString")),
    type_code: text(root, "rsm:ExchangedDocument/ram:TypeCode") || "380",
    note: nodes(root, "rsm:ExchangedDocument/ram:IncludedNote/ram:Content").map((n) => n.textContent || "").join(" ").trim(),
    buyer_reference: text(agr, "ram:BuyerReference"),
    order_reference: text(agr, "ram:BuyerOrderReferencedDocument/ram:IssuerAssignedID"),
    project_reference: text(agr, "ram:SpecifiedProcuringProject/ram:ID"),
    delivery_date: date102(text(tx, "ram:ApplicableHeaderTradeDelivery/ram:ActualDeliverySupplyChainEvent/ram:OccurrenceDateTime/udt:DateTimeString")),
    currency: text(stl, "ram:InvoiceCurrencyCode") || "EUR",
    due_date: date102(text(stl, "ram:SpecifiedTradePaymentTerms/ram:DueDateDateTime/udt:DateTimeString")),
    payment_terms: raw(stl, "ram:SpecifiedTradePaymentTerms/ram:Description"),
    payment_means: text(pm, "ram:TypeCode") || "58",
    iban: text(pm, "ram:PayeePartyCreditorFinancialAccount/ram:IBANID"),
    account_name: text(pm, "ram:PayeePartyCreditorFinancialAccount/ram:AccountName"),
    bic: text(pm, "ram:PayeeSpecifiedCreditorFinancialInstitution/ram:BICID"),
    exemption_reason: text(stl, "ram:ApplicableTradeTax/ram:ExemptionReason"),
    period_start: date102(text(stl, "ram:BillingSpecifiedPeriod/ram:StartDateTime/udt:DateTimeString")),
    period_end: date102(text(stl, "ram:BillingSpecifiedPeriod/ram:EndDateTime/udt:DateTimeString")),
    prepaid_amount: text(stl, "ram:SpecifiedTradeSettlementHeaderMonetarySummation/ram:TotalPrepaidAmount"),
  });
  inv.seller = ciiParty(first(agr, "ram:SellerTradeParty"));
  inv.buyer = ciiParty(first(agr, "ram:BuyerTradeParty"));
  inv.allowances = nodes(stl, "ram:SpecifiedTradeAllowanceCharge").map((ac) => allowance({
    reason: text(ac, "ram:Reason") || text(ac, "ram:ReasonCode"), amount: text(ac, "ram:ActualAmount") || "0",
    percent: text(ac, "ram:CalculationPercent"), base: text(ac, "ram:BasisAmount"),
    vat_category: text(ac, "ram:CategoryTradeTax/ram:CategoryCode") || "S",
    vat_rate: text(ac, "ram:CategoryTradeTax/ram:RateApplicablePercent") || "0",
    charge: text(ac, "ram:ChargeIndicator/udt:Indicator") === "true" ? "true" : "",
  }));
  inv.lines = nodes(tx, "ram:IncludedSupplyChainTradeLineItem").map((li) => {
    const qty = first(li, "ram:SpecifiedLineTradeDelivery/ram:BilledQuantity");
    return line({
      name: text(li, "ram:SpecifiedTradeProduct/ram:Name"), description: text(li, "ram:SpecifiedTradeProduct/ram:Description"),
      quantity: (qty?.textContent || "1").trim(), unit: qty?.getAttribute("unitCode") || "C62",
      unit_price: text(li, "ram:SpecifiedLineTradeAgreement/ram:NetPriceProductTradePrice/ram:ChargeAmount") || "0",
      vat_category: text(li, "ram:SpecifiedLineTradeSettlement/ram:ApplicableTradeTax/ram:CategoryCode") || "S",
      vat_rate: text(li, "ram:SpecifiedLineTradeSettlement/ram:ApplicableTradeTax/ram:RateApplicablePercent") || "0",
    });
  });
  return inv;
}

function ciiParty(p: Element | null): Party {
  if (!p) return party();
  const a = "ram:PostalTradeAddress/", c = "ram:DefinedTradeContact/";
  return party({
    name: text(p, "ram:Name"), street: text(p, a + "ram:LineOne"), city: text(p, a + "ram:CityName"),
    postcode: text(p, a + "ram:PostcodeCode"), country: text(p, a + "ram:CountryID") || "DE",
    vat_id: text(p, "ram:SpecifiedTaxRegistration/ram:ID[@schemeID='VA']"),
    tax_number: text(p, "ram:SpecifiedTaxRegistration/ram:ID[@schemeID='FC']"),
    email: text(p, "ram:URIUniversalCommunication/ram:URIID"), contact_name: text(p, c + "ram:PersonName"),
    phone: text(p, c + "ram:TelephoneUniversalCommunication/ram:CompleteNumber"),
    contact_email: text(p, c + "ram:EmailURIUniversalCommunication/ram:URIID"),
  });
}

export function readInvoiceXml(root: Element): Invoice | null {
  const k = kind(root);
  return k === "ubl" ? readUbl(root) : k === "cii" ? readCii(root) : null;
}
