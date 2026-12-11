# pdf-md-xml

Claude Desktop extension (MCP Bundle, `.mcpb`) that runs **Docling locally** to turn a PDF or PNG/JPG image into Markdown (OCR for images), extracts XML from it, then rebuilds a PDF from the XML.

## Tools
- `document_to_markdown(path)` → writes `file.md` next to the PDF/PNG/JPG
- `markdown_to_xml(markdown_path)` → writes `file.xml`
- `xml_to_pdf(xml_path)` → writes `file.rebuilt.pdf` (layout in `src/renderer.py`, placeholder until the schema lands)
- `rebuild_pdf(path)` → full pipeline PDF/PNG/JPG → MD → XML → PDF

## Choices
- **MCPB, `server.type: "uv"`** (manifest 0.4): Claude Desktop installs the Python deps itself from `pyproject.toml`, so we don't ship docling/torch inside the bundle.
- **Files in, files out**: tools take paths and write outputs beside the PDF, so big documents never go through the chat.
- **XML step is pluggable**: replace `extract()` in `src/extractor.py` when the schema arrives. The current one is a placeholder.

## Dev
```bash
uv run src/extractor.py                                 # self-check of the XML step
npx @modelcontextprotocol/inspector uv run src/server.py
npx @anthropic-ai/mcpb validate manifest.json
npx @anthropic-ai/mcpb pack                             # -> pdf-md-xml.mcpb
```
First Docling run downloads its layout models (~hundreds of MB).

## Known risks
- `uv` bundles are newer; some Claude Desktop versions have refused them when no system Python is present.
- Docling pulls in torch, so the first install is large and slow.
