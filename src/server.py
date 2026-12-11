"""MCP server: PDF -> Markdown (Docling, local) -> XML (pluggable extractor)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from mcp.server.mcpserver import MCPServer
from extractor import extract

mcp = MCPServer("pdf-md-xml")
_converter = None


def _pdf(path: str) -> Path:
    p = Path(path).expanduser().resolve()
    if p.suffix.lower() != ".pdf" or not p.is_file():
        raise ValueError(f"Not a readable PDF: {p}")
    return p


@mcp.tool()
def pdf_to_markdown(pdf_path: str) -> str:
    """Convert a local PDF to Markdown with Docling. Writes <name>.md next to the PDF and returns its path."""
    global _converter
    if _converter is None:  # lazy: docling import + model load is slow
        from docling.document_converter import DocumentConverter
        _converter = DocumentConverter()
    pdf = _pdf(pdf_path)
    md = pdf.with_suffix(".md")
    md.write_text(_converter.convert(pdf).document.export_to_markdown(), encoding="utf-8")
    return str(md)


@mcp.tool()
def markdown_to_xml(markdown_path: str) -> str:
    """Extract XML from a Markdown file. Writes <name>.xml next to it and returns its path."""
    md = Path(markdown_path).expanduser().resolve()
    xml = md.with_suffix(".xml")
    xml.write_text(extract(md.read_text(encoding="utf-8")), encoding="utf-8")
    return str(xml)


@mcp.tool()
def pdf_to_xml(pdf_path: str) -> str:
    """Convert a local PDF to Markdown, then to XML. Returns the XML file path."""
    return markdown_to_xml(pdf_to_markdown(pdf_path))


if __name__ == "__main__":
    mcp.run()
