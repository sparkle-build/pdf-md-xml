"""Glue used by both the web UI and the MCP tools: file -> Invoice -> XRechnung UBL -> validation -> PDF."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from .ingest import ingest
from .model import Invoice, to_ubl
from .render import render_pdf
from .validator import Result, validator


@dataclass
class Outcome:
    invoice: Invoice
    xml: str
    validation: Result
    pdf: bytes
    notes: list[str] = field(default_factory=list)
    original_validation: Result | None = None  # the uploaded XML checked as-is, when it was UBL/CII
    engine: str = ""          # layout | docling | pypdf | xml | csv
    source_text: str = ""     # what the engine read (Docling Markdown, text-layer rows)

    def as_dict(self) -> dict:
        return {
            "invoice": self.invoice.to_dict(),
            "notes": self.notes,
            "validation": self.validation.as_dict(),
            "original_validation": self.original_validation.as_dict() if self.original_validation else None,
            "engine": self.engine,
            "source_text": self.source_text,
        }


def fill_defaults(inv: Invoice) -> list[str]:
    """Safe gap-filling only (no invented business data)."""
    notes = []
    for role, p in (("Seller", inv.seller), ("Buyer", inv.buyer)):
        if not p.email and p.contact_email:
            p.email = p.contact_email
            notes.append(f"{role} electronic address (BT-34/49) taken from the contact e-mail.")
    if not inv.buyer_reference and (inv.order_reference or inv.project_reference):
        inv.buyer_reference = inv.order_reference or inv.project_reference
        notes.append(f"No Leitweg-ID found: buyer reference (BT-10) set to the "
                     f"{'order' if inv.order_reference else 'project'} number {inv.buyer_reference}. "
                     "Replace it if the buyer gave you a Leitweg-ID or another reference.")
    if inv.seller.email and not inv.seller.contact_email:
        inv.seller.contact_email = inv.seller.email
        notes.append("Seller contact e-mail (BT-43) taken from the seller's e-mail address.")
    if inv.seller.contact_name == "" and inv.seller.name and (inv.seller.phone or inv.seller.contact_email):
        inv.seller.contact_name = inv.seller.name
    return notes


def build(inv: Invoice, notes: list[str] | None = None, original: Result | None = None) -> Outcome:
    notes = (notes or []) + fill_defaults(inv)
    xml = to_ubl(inv)
    res = validator().validate(xml, reference=f"{inv.number or 'invoice'}.xml")
    pdf = render_pdf(inv, xml, f"{_safe(inv.number) or 'invoice'}.xrechnung.xml")
    return Outcome(inv, xml, res, pdf, notes, original)


def process(path: Path, engine: str = "auto") -> Outcome:
    extra: dict = {}
    inv, notes, original_xml = ingest(path, engine, extra)
    original = validator().validate(original_xml, reference=path.name) if original_xml else None
    if original_xml:
        from lxml import etree
        from .model import dec
        stated = etree.fromstring(original_xml).xpath(
            "string((//*[local-name()='PayableAmount' or local-name()='DuePayableAmount'])[1])")
        gross = inv.totals()["gross"]
        if stated and dec(stated) != gross:
            notes.append(f"Payable amount in the upload is {stated}, recomputed from the lines it is {gross}: "
                         "allowances, charges or prepayments are not carried over by the converter.")
    if original is not None:
        notes.append("Uploaded XML checked as received: "
                     + ("accepted." if original.accepted else f"{len(original.errors)} error(s).")
                     + " The XRechnung UBL below is regenerated from its data.")
    out = build(inv, notes, original)
    out.engine = extra.get("engine") or ("xml" if original_xml else path.suffix.lower().lstrip("."))
    out.source_text = extra.get("text", "")
    return out


def _safe(s: str) -> str:
    return "".join(c if c.isalnum() or c in "-_." else "_" for c in s)[:60]
