// Invoice model: the EN 16931 subset the converter fills. Plain JSON objects, string values (as typed in forms).
import { Decimal, ZERO, dec, money, sum } from "./num";

export interface Party {
  name: string; street: string; city: string; postcode: string; country: string;
  vat_id: string; tax_number: string; email: string; contact_name: string; phone: string; contact_email: string;
}
export interface Line {
  name: string; quantity: string; unit: string; unit_price: string; vat_category: string; vat_rate: string; description: string;
}
/** Document-level allowance (BG-20), or charge (BG-21) when charge === "true". */
export interface Allowance {
  reason: string; amount: string; percent: string; base: string; vat_category: string; vat_rate: string; charge: string;
}
export interface Invoice {
  number: string; issue_date: string; due_date: string; delivery_date: string; type_code: string; currency: string;
  buyer_reference: string; order_reference: string; project_reference: string; note: string; payment_terms: string;
  payment_means: string; iban: string; bic: string; account_name: string; exemption_reason: string;
  period_start: string; period_end: string; prepaid_amount: string;
  seller: Party; buyer: Party; lines: Line[]; allowances: Allowance[];
}

export const party = (p: Partial<Party> = {}): Party => ({
  name: "", street: "", city: "", postcode: "", country: "DE", vat_id: "", tax_number: "", email: "",
  contact_name: "", phone: "", contact_email: "", ...clean(p),
});
export const line = (l: Partial<Line> = {}): Line => ({
  name: "", quantity: "1", unit: "C62", unit_price: "0", vat_category: "S", vat_rate: "19", description: "", ...clean(l),
});
export const allowance = (a: Partial<Allowance> = {}): Allowance => ({
  reason: "", amount: "0", percent: "", base: "", vat_category: "S", vat_rate: "19", charge: "", ...clean(a),
});
export function invoice(d: Partial<Omit<Invoice, "seller" | "buyer" | "lines" | "allowances">> & {
  seller?: Partial<Party>; buyer?: Partial<Party>; lines?: Partial<Line>[]; allowances?: Partial<Allowance>[];
} = {}): Invoice {
  const { seller, buyer, lines, allowances, ...rest } = d;
  return {
    number: "", issue_date: "", due_date: "", delivery_date: "", type_code: "380", currency: "EUR",
    buyer_reference: "", order_reference: "", project_reference: "", note: "", payment_terms: "", payment_means: "58",
    iban: "", bic: "", account_name: "", exemption_reason: "", period_start: "", period_end: "", prepaid_amount: "",
    ...clean(rest as Record<string, unknown>),
    seller: party(seller), buyer: party(buyer),
    lines: (lines || []).map(line), allowances: (allowances || []).map(allowance),
  };
}
function clean<T extends object>(o: T): Partial<T> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && typeof v !== "object") out[k] = String(v);
  return out as Partial<T>;
}

export const EXEMPT = new Set(["E", "AE", "K", "G", "O", "Z"]);
export const rateOf = (cat: string, rate: string) => (EXEMPT.has(cat) ? ZERO : dec(rate));
export const lineNet = (l: Line) => money(dec(l.quantity).times(dec(l.unit_price)));
export const isCharge = (a: Allowance) => ["true", "1", "yes", "on"].includes(String(a.charge).toLowerCase());
export const signedAllowance = (a: Allowance) => {
  const v = money(dec(a.amount).abs());
  return isCharge(a) ? v : v.negated();
};

export interface TaxGroup { cat: string; rate: Decimal; base: Decimal; tax: Decimal }

export function taxBreakdown(inv: Invoice): TaxGroup[] {
  const groups = new Map<string, TaxGroup>();
  const add = (cat: string, rate: string, amount: Decimal) => {
    const c = cat || "S", r = rateOf(c, rate), k = `${c}|${r.toString()}`;
    const g = groups.get(k) || { cat: c, rate: r, base: ZERO, tax: ZERO };
    g.base = g.base.plus(amount);
    groups.set(k, g);
  };
  inv.lines.forEach((l) => add(l.vat_category, l.vat_rate, lineNet(l)));
  inv.allowances.forEach((a) => add(a.vat_category, a.vat_rate, signedAllowance(a)));
  return [...groups.values()]
    .map((g) => ({ ...g, tax: money(g.base.times(g.rate).dividedBy(100)) }))
    .sort((a, b) => (a.cat + a.rate.toFixed(4)).localeCompare(b.cat + b.rate.toFixed(4)));
}

export function totals(inv: Invoice) {
  const net = money(sum(inv.lines.map(lineNet)));
  const allowances = money(sum(inv.allowances.filter((a) => !isCharge(a)).map((a) => signedAllowance(a).negated())));
  const charges = money(sum(inv.allowances.filter(isCharge).map(signedAllowance)));
  const tax_exclusive = net.minus(allowances).plus(charges);
  const tax = money(sum(taxBreakdown(inv).map((g) => g.tax)));
  const gross = tax_exclusive.plus(tax);
  const prepaid = money(dec(inv.prepaid_amount));
  return { net, allowances, charges, tax_exclusive, tax, gross, prepaid, payable: gross.minus(prepaid) };
}
export type Totals = ReturnType<typeof totals>;
