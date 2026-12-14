// Decimal helpers: amounts are computed with decimal.js-light, never with binary floats.
import Decimal from "decimal.js-light";

export { Decimal };
export const ZERO = new Decimal(0);

/** Parse German or English formatted numbers ("1.234,56", "1,234.56", "12,5 %", "€ 3"). Invalid -> 0. */
export function dec(v: unknown): Decimal {
  if (v instanceof Decimal) return v;
  let s = String(v ?? "").trim().replace(/[  €%]/g, "").replace("−", "-");
  if (!s) return ZERO;
  if (s.includes(",") && s.includes(".")) {
    s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (s.includes(",")) s = s.replace(",", ".");
  try { return new Decimal(s); } catch { return ZERO; }
}

/** Round half up to cents. */
export const money = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
/** Plain decimal string without exponent and trailing zeros ("18.5", "12"). */
export const plain = (v: unknown) => {
  const d = dec(v);
  const s = d.toFixed(Math.max(0, d.decimalPlaces()));
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
};
export const fix2 = (v: Decimal) => money(v).toFixed(2);
export const sum = (xs: Decimal[]) => xs.reduce((a, b) => a.plus(b), ZERO);
export const dmax = (a: Decimal, b: Decimal) => (a.gte(b) ? a : b);
