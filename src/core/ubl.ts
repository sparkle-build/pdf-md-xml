// Invoice model -> XRechnung 3.0 UBL Invoice. Element order follows the UBL 2.1 XSD sequences.
import { type Invoice, isCharge, lineNet, rateOf, taxBreakdown, totals } from "./model";
import { Decimal, dec, fix2, money, plain } from "./num";
import { esc, NS } from "./xml";

export const XRECHNUNG_ID = "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0";
export const PEPPOL_PROFILE = "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0";
const DEFAULT_EXEMPTION: Record<string, string> = {
  E: "Steuerbefreit", AE: "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge)",
  K: "Innergemeinschaftliche Lieferung", G: "Ausfuhrlieferung", O: "Nicht steuerbar",
};

class W {
  out: string[] = [];
  depth = 1;
  open(tag: string) { this.out.push(`${"  ".repeat(this.depth)}<cac:${tag}>`); this.depth++; return this; }
  close(tag: string) { this.depth--; this.out.push(`${"  ".repeat(this.depth)}</cac:${tag}>`); return this; }
  cbc(tag: string, value: string | undefined | null, attrs: Record<string, string> = {}) {
    if (value === undefined || value === null || value === "") return this;
    const a = Object.entries(attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join("");
    this.out.push(`${"  ".repeat(this.depth)}<cbc:${tag}${a}>${esc(value)}</cbc:${tag}>`);
    return this;
  }
}

export function toUbl(inv: Invoice): string {
  const cur = inv.currency || "EUR";
  const w = new W();
  const amt = (tag: string, v: Decimal) => w.cbc(tag, fix2(v), { currencyID: cur });

  w.cbc("CustomizationID", XRECHNUNG_ID).cbc("ProfileID", PEPPOL_PROFILE).cbc("ID", inv.number)
    .cbc("IssueDate", inv.issue_date).cbc("DueDate", inv.due_date).cbc("InvoiceTypeCode", inv.type_code || "380")
    .cbc("Note", inv.note).cbc("DocumentCurrencyCode", cur).cbc("BuyerReference", inv.buyer_reference);
  if (inv.period_start || inv.period_end)
    w.open("InvoicePeriod").cbc("StartDate", inv.period_start).cbc("EndDate", inv.period_end).close("InvoicePeriod");
  if (inv.order_reference) w.open("OrderReference").cbc("ID", inv.order_reference).close("OrderReference");
  if (inv.project_reference) w.open("ProjectReference").cbc("ID", inv.project_reference).close("ProjectReference");

  for (const [role, p] of [["AccountingSupplierParty", inv.seller], ["AccountingCustomerParty", inv.buyer]] as const) {
    w.open(role).open("Party").cbc("EndpointID", p.email, { schemeID: "EM" });
    w.open("PostalAddress").cbc("StreetName", p.street).cbc("CityName", p.city).cbc("PostalZone", p.postcode)
      .open("Country").cbc("IdentificationCode", (p.country || "DE").toUpperCase()).close("Country").close("PostalAddress");
    if (p.vat_id)
      w.open("PartyTaxScheme").cbc("CompanyID", p.vat_id.replace(/\s/g, "")).open("TaxScheme").cbc("ID", "VAT")
        .close("TaxScheme").close("PartyTaxScheme");
    if (role === "AccountingSupplierParty" && p.tax_number)
      w.open("PartyTaxScheme").cbc("CompanyID", p.tax_number).open("TaxScheme").cbc("ID", "FC")
        .close("TaxScheme").close("PartyTaxScheme");
    w.open("PartyLegalEntity").cbc("RegistrationName", p.name).close("PartyLegalEntity");
    if (p.contact_name || p.phone || p.contact_email)
      w.open("Contact").cbc("Name", p.contact_name).cbc("Telephone", p.phone).cbc("ElectronicMail", p.contact_email).close("Contact");
    w.close("Party").close(role);
  }

  if (inv.delivery_date) w.open("Delivery").cbc("ActualDeliveryDate", inv.delivery_date).close("Delivery");
  w.open("PaymentMeans").cbc("PaymentMeansCode", inv.payment_means || "58");
  if (inv.iban) {
    w.open("PayeeFinancialAccount").cbc("ID", inv.iban.replace(/\s/g, "").toUpperCase()).cbc("Name", inv.account_name);
    if (inv.bic) w.open("FinancialInstitutionBranch").cbc("ID", inv.bic.replace(/\s/g, "").toUpperCase()).close("FinancialInstitutionBranch");
    w.close("PayeeFinancialAccount");
  }
  w.close("PaymentMeans");
  if (inv.payment_terms) {
    let terms = inv.payment_terms.trim();
    if (terms.includes("#SKONTO#")) terms += "\n"; // BR-DE-18: every Skonto line ends with a line break
    w.open("PaymentTerms").cbc("Note", terms).close("PaymentTerms");
  }

  for (const a of inv.allowances) {
    const amount = money(dec(a.amount).abs()), pct = dec(a.percent), base = money(dec(a.base).abs());
    const consistent = !pct.isZero() && !base.isZero() && money(base.times(pct).dividedBy(100)).equals(amount);
    w.open("AllowanceCharge").cbc("ChargeIndicator", isCharge(a) ? "true" : "false")
      .cbc("AllowanceChargeReason", a.reason || (isCharge(a) ? "Zuschlag" : "Nachlass"));
    if (consistent) w.cbc("MultiplierFactorNumeric", plain(pct));
    amt("Amount", amount);
    if (consistent) amt("BaseAmount", base);
    w.open("TaxCategory").cbc("ID", a.vat_category || "S").cbc("Percent", plain(rateOf(a.vat_category, a.vat_rate)))
      .open("TaxScheme").cbc("ID", "VAT").close("TaxScheme").close("TaxCategory").close("AllowanceCharge");
  }

  const t = totals(inv);
  w.open("TaxTotal");
  amt("TaxAmount", t.tax);
  for (const g of taxBreakdown(inv)) {
    w.open("TaxSubtotal");
    amt("TaxableAmount", g.base);
    amt("TaxAmount", g.tax);
    w.open("TaxCategory").cbc("ID", g.cat).cbc("Percent", plain(g.rate)); // BR-DE-14 wants BT-119 even for O
    if (["E", "AE", "K", "G", "O"].includes(g.cat)) w.cbc("TaxExemptionReason", inv.exemption_reason || DEFAULT_EXEMPTION[g.cat]);
    w.open("TaxScheme").cbc("ID", "VAT").close("TaxScheme").close("TaxCategory").close("TaxSubtotal");
  }
  w.close("TaxTotal");

  w.open("LegalMonetaryTotal");
  amt("LineExtensionAmount", t.net);
  amt("TaxExclusiveAmount", t.tax_exclusive);
  amt("TaxInclusiveAmount", t.gross);
  if (inv.allowances.some((a) => !isCharge(a))) amt("AllowanceTotalAmount", t.allowances);
  if (inv.allowances.some(isCharge)) amt("ChargeTotalAmount", t.charges);
  if (!t.prepaid.isZero()) amt("PrepaidAmount", t.prepaid);
  amt("PayableAmount", t.payable);
  w.close("LegalMonetaryTotal");

  inv.lines.forEach((l, i) => {
    let qty = dec(l.quantity), price = dec(l.unit_price);
    if (price.isNegative()) { qty = qty.negated(); price = price.negated(); } // BR-27: no negative item price
    w.open("InvoiceLine").cbc("ID", String(i + 1)).cbc("InvoicedQuantity", plain(qty), { unitCode: l.unit || "C62" });
    amt("LineExtensionAmount", lineNet(l));
    w.open("Item").cbc("Description", l.description).cbc("Name", l.name).open("ClassifiedTaxCategory").cbc("ID", l.vat_category || "S");
    if (l.vat_category !== "O") w.cbc("Percent", plain(rateOf(l.vat_category, l.vat_rate))); // BR-O-05
    w.open("TaxScheme").cbc("ID", "VAT").close("TaxScheme").close("ClassifiedTaxCategory").close("Item");
    w.open("Price").cbc("PriceAmount", plain(price), { currencyID: cur }).close("Price").close("InvoiceLine");
  });

  return `<?xml version='1.0' encoding='UTF-8'?>\n<Invoice xmlns="${NS.inv}" xmlns:cac="${NS.cac}" xmlns:cbc="${NS.cbc}">\n${w.out.join("\n")}\n</Invoice>\n`;
}
