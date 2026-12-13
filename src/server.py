"""MCP server: local e-invoice pipeline.

PDF/PNG/JPG -> Markdown (Docling) -> XRechnung 3.0 UBL -> KoSIT validation -> rebuilt PDF,
plus CSV / any XML input and a local web UI.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from mcp.server.mcpserver import MCPServer

from einvoice.ingest import from_text, ingest, pdf_text
from einvoice.model import to_ubl
from einvoice.pipeline import Outcome, build, process
from einvoice.readers import read_invoice_xml
from einvoice.render import render_pdf
from einvoice.validator import validator

mcp = MCPServer("pdf-md-xml")
DOCS = {".pdf", ".png", ".jpg", ".jpeg"}
INPUTS = DOCS | {".csv", ".tsv", ".xml", ".txt"}


def _input(path: str, allowed=INPUTS) -> Path:
    p = Path(path).expanduser().resolve()
    if p.suffix.lower() not in allowed or not p.is_file():
        raise ValueError(f"Not a readable {'/'.join(sorted(s[1:].upper() for s in allowed))} file: {p}")
    return p


def _summary(o: Outcome, written: dict[str, Path]) -> str:
    v = o.validation
    lines = [f"{'VALID' if v.accepted else 'INVALID'} XRechnung ({v.scenario}): {v.recommendation}",
             *(f"{k}: {p}" for k, p in written.items())]
    if o.original_validation:
        ov = o.original_validation
        lines.append(f"uploaded XML as received: {'accepted' if ov.accepted else 'rejected'}, {len(ov.errors)} error(s)")
    lines += [f"note: {n}" for n in o.notes]
    for m in v.messages:
        if m.level != "information":
            lines.append(f"{m.level.upper()} {m.code or m.source}: {m.text}")
    return "\n".join(lines)


@mcp.tool()
def document_to_markdown(path: str) -> str:
    """Convert a local PDF, PNG or JPG to Markdown with Docling (OCR for images). Writes <name>.md next to it and returns its path."""
    src = _input(path, DOCS)
    md = src.with_suffix(".md")
    md.write_text(pdf_text(src)[0], encoding="utf-8")
    return str(md)


@mcp.tool()
def markdown_to_xml(markdown_path: str) -> str:
    """Extract an XRechnung 3.0 UBL invoice from a Markdown file (heuristic). Writes <name>.xml next to it and returns its path."""
    md = Path(markdown_path).expanduser().resolve()
    inv, _ = from_text(md.read_text(encoding="utf-8"))
    xml = md.with_suffix(".xml")
    xml.write_text(to_ubl(inv), encoding="utf-8")
    return str(xml)


@mcp.tool()
def xml_to_pdf(xml_path: str) -> str:
    """Render a UBL or CII invoice XML as a PDF (XML embedded). Writes <name>.rebuilt.pdf next to it and returns its path."""
    from lxml import etree

    src = Path(xml_path).expanduser().resolve()
    data = src.read_bytes()
    inv = read_invoice_xml(etree.fromstring(data, etree.XMLParser(resolve_entities=False, no_network=True)))
    if inv is None:
        raise ValueError("Not a UBL or CII invoice; use convert_to_xrechnung for other XML.")
    out = src.with_suffix(".rebuilt.pdf")  # never overwrite the source PDF
    out.write_bytes(render_pdf(inv, data.decode("utf-8"), src.name))
    return str(out)


@mcp.tool()
def validate_xrechnung(xml_path: str) -> str:
    """Validate a UBL/CII invoice XML exactly as it is, with the KoSIT XRechnung 3.0 configuration
    (XML Schema + EN16931 + XRechnung Schematron). Writes <name>.report.html (official Prüfbericht) and returns the findings."""
    src = _input(xml_path, {".xml"})
    r = validator().validate(src.read_bytes(), reference=src.name)
    rep = src.with_suffix(".report.html")
    rep.write_text(r.report_html or "", encoding="utf-8")
    out = [f"{'VALID' if r.accepted else 'INVALID'} ({r.scenario or 'no scenario matched'}): {r.recommendation}", f"report: {rep}"]
    out += [f"{m.level.upper()} {m.code or m.source}: {m.text} [{m.location}]" for m in r.messages]
    return "\n".join(out)


@mcp.tool()
def convert_to_xrechnung(path: str) -> str:
    """Convert a PDF, PNG/JPG, CSV or any XML invoice to XRechnung 3.0 UBL, validate it and rebuild the PDF.
    Writes <name>.xrechnung.xml, <name>.xrechnung.pdf and <name>.report.html next to the input; returns the findings.
    Text extraction is heuristic: open the validator UI to review and fix fields."""
    src = _input(path)
    o = process(src)
    base = src.with_name(src.stem)
    files = {"xml": base.with_suffix(".xrechnung.xml"), "pdf": base.with_suffix(".xrechnung.pdf"),
             "report": base.with_suffix(".report.html")}
    files["xml"].write_text(o.xml, encoding="utf-8")
    files["pdf"].write_bytes(o.pdf)
    files["report"].write_text(o.validation.report_html, encoding="utf-8")
    return _summary(o, files)


@mcp.tool()
def rebuild_pdf(path: str) -> str:
    """Full pipeline for a local PDF, PNG or JPG: Markdown -> XRechnung XML -> validation -> rebuilt PDF."""
    return convert_to_xrechnung(str(_input(path, DOCS)))


@mcp.tool()
def open_validator_ui(port: int = 8765) -> str:
    """Start the local XRechnung validator web UI (upload, edit fields, see errors, preview PDF) and return its URL."""
    from webapp import serve_in_background

    url = serve_in_background(port)
    try:
        import webbrowser
        webbrowser.open(url)
    except Exception:
        pass
    return f"Validator UI running at {url} (local only)."


if __name__ == "__main__":
    mcp.run()
