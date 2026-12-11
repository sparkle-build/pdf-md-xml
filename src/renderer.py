"""XML -> PDF step. Replace `render` with a real invoice layout once the schema is shared.

Contract: take the XML string and an output path, write a PDF there.
"""
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate


def render(xml: str, out_path: str) -> None:
    # shortcut: generic layout for the placeholder schema (heading + text per <section>), replace with invoice fields (parties, line items, totals) when the schema lands
    root = ET.fromstring(xml.encode("utf-8"))
    styles = getSampleStyleSheet()
    story = []
    for section in root.iter("section"):
        if section.get("title"):
            story.append(Paragraph(escape(section.get("title")), styles["Heading2"]))
        for line in (section.text or "").splitlines():
            if line.strip():
                story.append(Paragraph(escape(line), styles["Normal"]))
    SimpleDocTemplate(out_path, pagesize=A4).build(story)
