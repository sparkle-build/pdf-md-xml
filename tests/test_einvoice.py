import sys
from pathlib import Path

from decimal import Decimal

import pytest
from lxml import etree

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
SAMPLES = Path(__file__).parent / "samples"

from einvoice.ingest import embedded_xml, from_text, parse_date  # noqa: E402
from einvoice.model import Invoice, to_ubl  # noqa: E402
from einvoice.pipeline import process  # noqa: E402
from einvoice.validator import FRAMEWORK_XSD, validator  # noqa: E402


@pytest.mark.parametrize("name", ["01.01a-INVOICE_ubl.xml", "01.01a-INVOICE_uncefact.xml"])
def test_official_samples_accepted(name):
    r = validator().validate((SAMPLES / name).read_bytes())
    assert r.accepted, r.messages
    assert r.scenario.startswith("EN16931 XRechnung")
    assert "anzunehmen" in r.recommendation


def test_report_input_and_svrl_follow_framework_xsds():
    # the KoSIT framework XSDs are what the validator is configured and reports with
    assert {p.name for p in FRAMEWORK_XSD.glob("*.xsd")} >= {"scenarios.xsd", "createReportInput.xsd", "svrl-kosit.xsd"}
    assert len(validator().scenarios) >= 6


def test_schema_error_reported_and_schematron_skipped():
    xml = (SAMPLES / "01.01a-INVOICE_ubl.xml").read_text(encoding="utf-8")
    broken = xml.replace("<cbc:IssueDate>", "<cbc:Bogus>x</cbc:Bogus><cbc:IssueDate>", 1)
    r = validator().validate(broken)
    assert not r.accepted
    assert r.errors and all(m.source == "schema" for m in r.errors)


def test_business_rule_errors():
    inv = process(SAMPLES / "invoice.csv").invoice
    inv.buyer_reference = ""      # BR-DE-15: Leitweg-ID / buyer reference is mandatory
    inv.seller.city = ""          # BR-DE-3
    r = validator().validate(to_ubl(inv))
    codes = {m.code for m in r.errors}
    assert not r.accepted and {"BR-DE-15", "BR-DE-3"} <= codes


def test_not_wellformed_and_no_scenario():
    assert validator().validate(b"<a>").messages[0].source == "xml"
    r = validator().validate(b"<x/>")
    assert r.scenario is None and not r.accepted


@pytest.mark.parametrize("name", ["invoice.csv", "order-export.xml", "01.01a-INVOICE_uncefact.xml"])
def test_inputs_convert_to_valid_xrechnung(name):
    o = process(SAMPLES / name)
    assert o.validation.accepted, [m.as_dict() for m in o.validation.errors]
    assert o.pdf.startswith(b"%PDF")
    assert etree.fromstring(o.xml.encode()).tag.endswith("}Invoice")


def test_cii_converted_keeps_totals():
    o = process(SAMPLES / "01.01a-INVOICE_uncefact.xml")
    src = etree.parse(str(SAMPLES / "01.01a-INVOICE_uncefact.xml"))
    due = src.xpath("string(//*[local-name()='DuePayableAmount'])")
    assert o.invoice.totals()["gross"] == Decimal(due)
    assert o.original_validation.accepted


def test_pdf_text_extraction_and_roundtrip(tmp_path):
    o = process(SAMPLES / "scanned-style-invoice.pdf")
    inv = o.invoice
    assert (inv.number, inv.issue_date, inv.buyer_reference) == ("NL-2026-118", "2026-12-05", "14-0815-42")
    assert inv.seller.vat_id == "DE811569869" and inv.iban == "DE75512108001245126199"
    assert len(inv.lines) == 2 and str(inv.totals()["gross"]) == "1892.10"
    # only gap left is the buyer's e-mail address, which the document does not contain
    assert {m.code for m in o.validation.errors} == {"PEPPOL-EN16931-R010"}
    inv.buyer.email = "rechnung@lfd.example"
    from einvoice.pipeline import build
    fixed = build(inv)
    assert fixed.validation.accepted
    pdf = tmp_path / "out.pdf"
    pdf.write_bytes(fixed.pdf)
    assert embedded_xml(fixed.pdf)
    again = process(pdf)
    assert again.original_validation.accepted and again.invoice.number == "NL-2026-118"


def test_markdown_table():
    md = """# Rechnung
Rechnungsnummer: 42
| Pos | Beschreibung | Menge | Einzelpreis | Gesamt |
|---|---|---|---|---|
| 1 | Beratung | 2 Std | 100,00 € | 200,00 € |
| | Summe | | | 200,00 € |
"""
    inv, _ = from_text(md)
    assert inv.number == "42" and len(inv.lines) == 1 and inv.lines[0].unit == "HUR"


def test_parse_date():
    assert parse_date("05.12.2026") == parse_date("2026-12-05") == parse_date("5 Dec 2026") == "2026-12-05"


def test_from_dict_roundtrip():
    inv = process(SAMPLES / "invoice.csv").invoice
    assert to_ubl(Invoice.from_dict(inv.to_dict())) == to_ubl(inv)
