"""Markdown -> XML step. Replace `extract` once the real schema arrives.

Contract: take the Markdown text, return a well-formed XML string.
"""
import re
import xml.etree.ElementTree as ET


def extract(markdown: str) -> str:
    # shortcut: placeholder schema (<document><section title=…>text</section>), swap for the real one when it is shared
    root = ET.Element("document")
    section = ET.SubElement(root, "section", title="")
    for line in markdown.splitlines():
        m = re.match(r"#{1,6}\s+(.*)", line)
        if m:
            section = ET.SubElement(root, "section", title=m.group(1).strip())
        elif line.strip():
            section.text = (section.text or "") + line.strip() + "\n"
    if not root[0].text:
        root.remove(root[0])
    ET.indent(root)
    return ET.tostring(root, encoding="unicode", xml_declaration=True)


if __name__ == "__main__":
    out = extract("intro\n# A\nhello\n## B\nworld")
    ET.fromstring(out.split("?>", 1)[1])  # well-formed
    assert '<section title="A">hello' in out and '<section title="B">world' in out and 'title=""' in out
    print(out)
