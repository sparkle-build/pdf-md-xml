"""Measure extraction accuracy of the PDF engines against a ground-truth JSON.

    uv run scripts/compare_engines.py invoice.pdf invoice.truth.json [--engines layout,docling] [--save-truth]

Ground truth = the expected invoice in the model's JSON shape (see tests/samples/*.truth.json).
Scores: header fields equal (after trimming), positions matched by (quantity, unit price) as a multiset,
and the derived amounts (net, allowances, VAT, prepaid, payable). --save-truth writes the layout reader's
result as a starting point for a truth file, which must then be checked by hand.
"""
import argparse
import json
import sys
import time
from collections import Counter
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from einvoice.model import Invoice, dec  # noqa: E402
from einvoice.pipeline import process  # noqa: E402

FIELDS = ["number", "issue_date", "due_date", "type_code", "period_start", "period_end", "project_reference",
          "order_reference", "buyer_reference", "payment_terms", "iban", "bic", "prepaid_amount",
          "seller.name", "seller.street", "seller.postcode", "seller.city", "seller.vat_id", "seller.tax_number",
          "seller.contact_name", "seller.phone", "seller.email",
          "buyer.name", "buyer.street", "buyer.postcode", "buyer.city", "buyer.email"]
AMOUNTS = ["net", "allowances", "tax", "gross", "prepaid", "payable"]


def get(d: dict, path: str) -> str:
    for k in path.split("."):
        d = d.get(k, "") if isinstance(d, dict) else ""
    return str(d or "").strip()


def norm(path: str, v: str) -> str:
    if path == "prepaid_amount":
        return str(dec(v)) if v else ""
    return " ".join(v.split()).lower()


def score(found: dict, truth: dict) -> dict:
    fields = [f for f in FIELDS if get(truth, f)]
    field_ok = [f for f in fields if norm(f, get(found, f)) == norm(f, get(truth, f))]
    key = lambda l: (dec(l["quantity"]) * (1 if dec(l["unit_price"]) >= 0 else -1), abs(dec(l["unit_price"])))
    t_lines, f_lines = Counter(map(key, truth["lines"])), Counter(map(key, found["lines"]))
    matched = sum((t_lines & f_lines).values())
    ft, tt = Invoice.from_dict(found).totals(), Invoice.from_dict(truth).totals()
    amount_ok = [a for a in AMOUNTS if ft[a] == tt[a]]
    total = len(fields) + len(truth["lines"]) + len(AMOUNTS)
    return {
        "fields": f"{len(field_ok)}/{len(fields)}",
        "missed_fields": {f: get(found, f) for f in fields if f not in field_ok},
        "positions_recall": f"{matched}/{len(truth['lines'])}",
        "positions_precision": f"{matched}/{len(found['lines'])}",
        "amounts": f"{len(amount_ok)}/{len(AMOUNTS)}",
        "wrong_amounts": {a: f"{ft[a]} (expected {tt[a]})" for a in AMOUNTS if a not in amount_ok},
        "overall": round((len(field_ok) + matched + len(amount_ok)) / total, 3),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf", type=Path)
    ap.add_argument("truth", type=Path)
    ap.add_argument("--engines", default="layout,docling")
    ap.add_argument("--save-truth", action="store_true")
    a = ap.parse_args()
    if a.save_truth:
        inv = process(a.pdf, "layout").invoice.to_dict()
        inv.pop("totals")
        a.truth.write_text(json.dumps(inv, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"wrote {a.truth}: check every value against the PDF before using it")
        return
    truth = json.loads(a.truth.read_text(encoding="utf-8"))
    report = {}
    for engine in a.engines.split(","):
        t0 = time.time()
        try:
            o = process(a.pdf, engine)
        except Exception as e:  # e.g. Docling not installed
            report[engine] = {"error": f"{type(e).__name__}: {e}"}
            continue
        report[engine] = {"seconds": round(time.time() - t0, 1), "used": o.engine, **score(o.invoice.to_dict(), truth)}
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
