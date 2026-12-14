# pdf-md-xml: XRechnung converter & validator

Runs entirely on your machine. Upload an invoice as **PDF, PNG/JPG, CSV or any XML**; it is converted to an
**XRechnung 3.0 e-invoice (UBL 2.1)**, validated exactly like the official KoSIT validator does, and the invoice
**PDF is regenerated** for preview (with the XML embedded, so the PDF can be uploaded again).

Ships two ways from the same code:
- a **local web UI**: a Vite + TypeScript frontend (`web/`) on top of the Python API (`uv run src/webapp.py` → http://127.0.0.1:8765), and
- a **Claude Desktop extension** (`.mcpb`) whose `open_validator_ui` tool starts that same UI, plus tools for Claude to convert/validate files directly.

## What the KoSIT XSDs are, and what is validated
The XSDs in [`itplr-kosit/validator/src/main/model/xsd`](https://github.com/itplr-kosit/validator/tree/main/src/main/model/xsd)
are the validator's own *framework* schemas, not invoice schemas:

| XSD | Role here |
|---|---|
| `scenarios.xsd` | Schema of the validator configuration. The XRechnung `scenarios.xml` is checked against it at start-up. |
| `createReportInput.xsd` (+ `svrl-kosit.xsd`, `xml.xsd`) | Schema of the intermediate result fed to the report stylesheet. Every check builds one and validates it. |
| `assertions.xsd`, `daemon.xsd` | Test assertions / daemon config of the Java tool; vendored for completeness, not used. |

The invoice rules come from the configuration those schemas describe: **KoSIT validator-configuration-xrechnung
v2026-08-31 (XRechnung 3.0.2)**, vendored in `resources/kosit/config`:
1. XML Schema: UBL 2.1 Invoice/CreditNote, or UN/CEFACT CII D16B
2. Schematron: EN 16931 (CEN rules 1.3.16) + XRechnung 3.0.2 (BR-DE-…), precompiled XSLT run with Saxon-HE
3. the scenario's report XSL → accept/reject verdict and the official HTML *Prüfbericht*

`src/einvoice/validator.py` is a Python port of the Java `DefaultCheck` pipeline (scenario match → XSD → Schematron
→ report), so results match the KoSIT tool: all 66 valid official samples of the
[XRechnung test suite](https://github.com/itplr-kosit/xrechnung-testsuite) "standard" cases are accepted as-is.

## Conversion
| Input | How |
|---|---|
| UBL / CII invoice XML | Validated **as received** (shown separately), then read into the model and re-emitted as XRechnung UBL. |
| PDF with embedded e-invoice XML (ZUGFeRD / Factur-X / our own output) | The embedded XML is used directly. |
| PDF with a text layer | Word positions (pdfplumber) regrouped into visual rows/columns: labelled fields (Rechnungsnr., Datum, Leistungszeitraum, Projektnr., Ansprechpartner, Steuernr., USt-IdNr., IBAN …), sender line + address window for seller/buyer, positions recognised by *quantity × price = total* (with continuation lines and negative "Wegfall" positions), discounts ("5 % Nachlass"), prepayments ("Summe Abschlagszahlungen"), VAT rate; the stated amount due is checked against the recomputed one. Handles construction-style layouts (Schlussrechnung → type 877). |
| Scans, PNG/JPG | Docling (OCR) → Markdown → heuristic field + line-table extraction. |
| CSV | One row per line item with invoice columns repeated (see `tests/samples/invoice.csv`), or two-column key/value. `,` `;` tab and `\|` delimiters; German or English headers. |
| Any other XML | Element names mapped through a German/English synonym table; repeated groups with quantity/price become line items. |

Everything extracted lands in an **editable form**; validation errors link to the field (by BT number / rule id),
so gaps such as a missing buyer e-mail or Leitweg-ID are fixed in the UI and re-validated in one click.
Downloads: XRechnung XML, rebuilt PDF, KoSIT report.

### Limits of the converter (the validator itself has none of these)
The model covers the common EN 16931 subset: parties, addresses, VAT IDs, contacts, dates, invoice period,
Leitweg-ID, order and project ref, SEPA credit transfer, payment terms (incl. `#SKONTO#`), line items with VAT
categories S/Z/E/AE/K/G/O, document-level allowances/charges and prepaid amounts.
Not carried over yet: card / direct-debit payment details, seller identifiers (BT-29/30), attachments. Of the 66
official samples, 54 still validate after the round trip through the converter; the other 12 use those features.
Totals are always recomputed; a note says whether the document's amount due matches.
If no Leitweg-ID is found, the order or project number is used as buyer reference (BT-10), with a note. Output is UBL Invoice (not CreditNote); the rebuilt PDF is a
normal PDF with the XML attached, not a PDF/A-3 ZUGFeRD container.

## Claude extension tools
- `open_validator_ui()` → starts the web UI and returns its URL
- `convert_to_xrechnung(path)` → writes `name.xrechnung.xml`, `name.xrechnung.pdf`, `name.report.html` and lists the findings
- `validate_xrechnung(xml_path)` → checks an XML as-is, writes `name.report.html`
- `document_to_markdown`, `markdown_to_xml`, `xml_to_pdf`, `rebuild_pdf` → the original step-by-step pipeline, now producing XRechnung

## PDF readers: text layer vs Docling
The upload panel lets you pick the reader: **Automatisch** (embedded XML, else text layer, else Docling),
**Textebene** or **Docling**; the "Gelesener Text" tab shows what the reader saw (rows of the text layer, or
Docling's Markdown). Measured with `scripts/compare_engines.py` against hand-checked ground truth:

| Document | Text layer | Docling |
|---|---|---|
| synthetic construction invoice (`tests/samples`, 22 fields / 4 positions / 6 amounts) | **100 %**, 0.7–4.8 s | 21.9 % (7/22 fields, 0/4 positions, 0/6 amounts), 52 s |
| PSEUDO_Schlussrechnung (8 pages, 18 fields / 33 positions / 6 amounts) | **100 %** | not measured yet |

Docling is a layout model for scans; on text PDFs it re-derives structure the PDF already has and loses it
in long position tables (its "hit the 1024-step decode limit" / "cells matched neither a row nor a column"
warnings). It runs locally in the Python backend; in-browser Docling would mean the Granite-Docling-258M
WebGPU model (hundreds of MB, slower, less accurate), so it is not used.

## Dev
```bash
uv run src/webapp.py                     # API + built UI on :8765 (PORT=… to change, --no-browser)
cd web && npm install && npm run dev     # Vite dev server on :5173 with hot reload, /api proxied to :8765
cd web && npm run build                  # type-check + build into src/static (commit it: the .mcpb serves it, no Node needed)
uv run scripts/compare_engines.py a.pdf a.truth.json   # accuracy of layout vs docling
uv run --group dev pytest -q tests       # official samples, rule errors, CSV/XML/PDF conversion, PDF round trip
npx @modelcontextprotocol/inspector uv run src/server.py
npx @anthropic-ai/mcpb validate manifest.json
npx @anthropic-ai/mcpb pack              # -> pdf-md-xml-0.2.0.mcpb
```
First Docling run downloads its layout models (~hundreds of MB). Validation itself needs no network.

## Layout
```
web/                                   Vite + TypeScript frontend (source)
src/static/                            built frontend (generated by `npm run build`)
src/webapp.py                          API (Starlette) + static host
src/server.py                          MCP server (Claude Desktop extension)
src/einvoice/validator.py              KoSIT check pipeline (lxml + Saxon-HE)
src/einvoice/model.py                  invoice model + XRechnung UBL writer
src/einvoice/readers.py                UBL / CII → model
src/einvoice/ingest.py                 PDF / image / CSV / generic XML / text → model
src/einvoice/pdflayout.py              text-layer PDFs: fields and positions from word coordinates
tests/make_sample_pdf.py               builds the synthetic sample PDFs
src/einvoice/render.py                 model → PDF (XML attached)
resources/kosit/framework-xsd          the validator's XSDs (Apache-2.0, itplr-kosit/validator)
resources/kosit/config                 XRechnung 3.0.2 validator configuration (Apache-2.0)
```

## Known risks
- `uv` bundles are newer; some Claude Desktop versions have refused them when no system Python is present.
- Docling pulls in torch, so the first install is large and slow.
- Text extraction from arbitrary PDFs is heuristic: always review the fields before sending an invoice.
