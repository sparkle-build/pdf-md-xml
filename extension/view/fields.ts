// The invoice fields the views offer for editing, and which of them the validators' errors point at.
// Shared by the in-chat view, the server (missing fields in the overview) and the overview page.
import type { Check } from "./data";

// The fields the form offers, with their EN 16931 business terms (BT); lines and allowances stay as they are.
export const FIELDS: [string, [string, string, string][]][] = [
  ["Rechnung", [["number", "Rechnungsnummer", "BT-1"], ["issue_date", "Rechnungsdatum (JJJJ-MM-TT)", "BT-2"], ["due_date", "Fälligkeitsdatum", "BT-9"],
    ["buyer_reference", "Leitweg-ID / Käuferreferenz", "BT-10"], ["order_reference", "Bestellnummer", "BT-13"], ["delivery_date", "Leistungsdatum", "BT-72"],
    ["period_start", "Leistungszeitraum von", "BT-73"], ["period_end", "Leistungszeitraum bis", "BT-74"], ["currency", "Währung", "BT-5"]]],
  ["Verkäufer", [["seller.name", "Name", "BT-27"], ["seller.street", "Straße", "BT-35"], ["seller.postcode", "PLZ", "BT-38"], ["seller.city", "Ort", "BT-37"],
    ["seller.country", "Land", "BT-40"], ["seller.email", "Elektronische Adresse (E-Mail)", "BT-34"], ["seller.vat_id", "USt-IdNr.", "BT-31"],
    ["seller.tax_number", "Steuernummer", "BT-32"], ["seller.contact_name", "Kontakt Name", "BT-41"], ["seller.phone", "Kontakt Telefon", "BT-42"],
    ["seller.contact_email", "Kontakt E-Mail", "BT-43"]]],
  ["Käufer", [["buyer.name", "Name", "BT-44"], ["buyer.street", "Straße", "BT-50"], ["buyer.postcode", "PLZ", "BT-53"], ["buyer.city", "Ort", "BT-52"],
    ["buyer.country", "Land", "BT-55"], ["buyer.email", "Elektronische Adresse (E-Mail)", "BT-49"], ["buyer.vat_id", "USt-IdNr.", "BT-48"]]],
  ["Zahlung", [["iban", "IBAN", "BT-84"], ["bic", "BIC", "BT-86"], ["account_name", "Kontoinhaber", "BT-85"], ["payment_means", "Zahlungsart (58 = SEPA)", "BT-81"],
    ["payment_terms", "Zahlungsbedingungen", "BT-20"], ["prepaid_amount", "Bereits gezahlt", "BT-113"], ["exemption_reason", "Befreiungsgrund", "BT-120"]]],
];
// Which BTs the errors talk about (the KoSIT/XRechnung texts name them, e.g. "[BR-DE-15] ... (BT-10)").
const BT_ALIASES: Record<string, string[]> = {
  "BT-34": ["PEPPOL-EN16931-R020"], "BT-49": ["PEPPOL-EN16931-R010"], "BT-10": ["BR-DE-15"], "BT-84": ["BR-DE-19", "BR-DE-23", "BR-50"],
  "BT-41": ["BR-DE-5"], "BT-42": ["BR-DE-6"], "BT-43": ["BR-DE-7"], "BT-31": ["BR-S-02"], "BT-1": ["BR-02"], "BT-2": ["BR-03"],
};
export function hotFields(c?: Check): Set<string> {
  const text = (c ? (c.kosit || c.app).findings.filter((f) => f.level === "error").map((f) => `${f.code} ${f.text}`).join(" ") : "");
  const hot = new Set<string>();
  for (const [, fs] of FIELDS) for (const [, , bt] of fs)
    if (new RegExp(`\\b${bt}\\b`).test(text) || (BT_ALIASES[bt] || []).some((a) => new RegExp(`\\b${a}\\b`).test(text))) hot.add(bt);
  return hot;
}


/** the fields named in the errors, in form order */
export const missingFields = (c?: Check) => {
  const hot = hotFields(c);
  return FIELDS.flatMap(([group, fs]) => fs.filter(([, , bt]) => hot.has(bt)).map(([key, label, bt]) => ({ key, label: `${group}: ${label}`, bt })));
};
