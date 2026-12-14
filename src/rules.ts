// Map validation messages to form fields: BT numbers in the text, plus rule ids that name no BT.
import type { Message } from "./api";

const BT: Record<string, string> = {
  "BT-1": "number", "BT-2": "issue_date", "BT-3": "type_code", "BT-5": "currency", "BT-9": "due_date",
  "BT-10": "buyer_reference", "BT-11": "project_reference", "BT-13": "order_reference", "BT-20": "payment_terms",
  "BT-22": "note", "BT-72": "delivery_date", "BT-73": "period_start", "BT-74": "period_end", "BT-81": "payment_means",
  "BT-84": "iban", "BT-85": "account_name", "BT-86": "bic", "BT-113": "prepaid_amount", "BT-120": "exemption_reason",
  "BT-27": "seller.name", "BT-31": "seller.vat_id", "BT-32": "seller.tax_number", "BT-34": "seller.email",
  "BT-35": "seller.street", "BT-37": "seller.city", "BT-38": "seller.postcode", "BT-40": "seller.country",
  "BT-41": "seller.contact_name", "BT-42": "seller.phone", "BT-43": "seller.contact_email", "BT-44": "buyer.name",
  "BT-48": "buyer.vat_id", "BT-49": "buyer.email", "BT-50": "buyer.street", "BT-52": "buyer.city",
  "BT-53": "buyer.postcode", "BT-55": "buyer.country",
};
const RULE: Record<string, string> = {
  "PEPPOL-EN16931-R010": "buyer.email", "PEPPOL-EN16931-R020": "seller.email", "BR-DE-15": "buyer_reference",
  "BR-DE-2": "seller.contact_name", "BR-DE-5": "seller.contact_name", "BR-DE-6": "seller.phone",
  "BR-DE-7": "seller.contact_email", "BR-DE-3": "seller.city", "BR-DE-4": "seller.postcode", "BR-DE-8": "buyer.city",
  "BR-DE-9": "buyer.postcode", "BR-DE-23-a": "iban", "BR-61": "iban", "BR-CO-25": "due_date",
  "BR-S-02": "seller.vat_id", "BR-S-03": "seller.vat_id", "BR-CO-26": "seller.vat_id", "BR-DE-16": "seller.vat_id",
  "BR-06": "seller.name", "BR-07": "buyer.name", "BR-02": "number", "BR-03": "issue_date",
};

export function fieldsFor(m: Message): string[] {
  const out = new Set<string>();
  if (RULE[m.code]) out.add(RULE[m.code]);
  for (const bt of m.text.match(/BT-\d+/g) || []) if (BT[bt]) out.add(BT[bt]);
  return [...out];
}
