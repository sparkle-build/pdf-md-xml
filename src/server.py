"""MCP server: PDF/PNG/JPG -> Markdown (Docling, local) -> XML (pluggable extractor)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from mcp.server.mcpserver import MCPServer
from extractor import extract
from renderer import render

mcp = MCPServer("pdf-md-xml")
_converter = None


SUPPORTED = {".pdf", ".png", ".jpg", ".jpeg"}


def _input(path: str) -> Path:
    p = Path(path).expanduser().resolve()
    if p.suffix.lower() not in SUPPORTED or not p.is_file():
        raise ValueError(f"Not a readable PDF/PNG/JPG file: {p}")
    return p


@mcp.tool()
def document_to_markdown(path: str) -> str:
    """Convert a local PDF, PNG or JPG to Markdown with Docling (OCR for images). Writes <name>.md next to it and returns its path."""
    global _converter
    if _converter is None:  # lazy: docling import + model load is slow
        from docling.document_converter import DocumentConverter
        _converter = DocumentConverter()
    src = _input(path)
    md = src.with_suffix(".md")
    md.write_text(_converter.convert(src).document.export_to_markdown(), encoding="utf-8")
    return str(md)


@mcp.tool()
def markdown_to_xml(markdown_path: str) -> str:
    """Extract XML from a Markdown file. Writes <name>.xml next to it and returns its path."""
    md = Path(markdown_path).expanduser().resolve()
    xml = md.with_suffix(".xml")
    xml.write_text(extract(md.read_text(encoding="utf-8")), encoding="utf-8")
    return str(xml)



@mcp.tool()
def xml_to_pdf(xml_path: str) -> str:
    """Rebuild a PDF from an extracted XML file. Writes <name>.rebuilt.pdf next to it and returns its path."""
    xml = Path(xml_path).expanduser().resolve()
    out = xml.with_suffix(".rebuilt.pdf")  # never overwrite the source PDF
    render(xml.read_text(encoding="utf-8"), str(out))
    return str(out)



@mcp.tool()
def rebuild_pdf(path: str) -> str:
    """Full pipeline for a local PDF, PNG or JPG: Markdown -> XML -> rebuilt PDF. Returns all three output paths."""
    md = document_to_markdown(path)
    xml = markdown_to_xml(md)
    return f"markdown: {md}\nxml: {xml}\npdf: {xml_to_pdf(xml)}"


if __name__ == "__main__":
    mcp.run()
