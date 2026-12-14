---
name: xrechnung
description: Convert an invoice (PDF, image, CSV, XML or a folder of them) to XRechnung and validate it with the XRechnung Validator extension. Use when the user types /xrechnung or asks for an XRechnung.
---

Use the XRechnung Validator tools (MCP server xrechnung-validator: the Claude Desktop extension, or the MCP server of the xrechnung plugin). If they are missing, tell the user to install the extension file `xrechnung-validator-<version>.mcpb` from https://github.com/sparkle-build/pdf-md-xml/releases in Claude Desktop (Settings → Extensions), or in Claude Code the plugin (`/plugin marketplace add sparkle-build/pdf-md-xml`, then `/plugin install xrechnung@xrechnung-tools`).

1. Get the invoice file or folder path from the user's message; if none is given, ask for it.
2. If it is a folder, call `convert_folder_to_xrechnung`. If it is already an XRechnung XML, call `validate_xrechnung`. Otherwise call `convert_to_xrechnung` with the path.
3. In Claude Desktop the result also appears as a view inside the chat (verdicts, findings, editable fields, PDF preview), so keep the text short. Report the result: accepted or rejected, from both validators (official KoSIT and the app's own; KoSIT's verdict counts), and list each error with its rule ID and the field that fixes it, in plain language.
4. Scans and photos are read with Docling. If the result says Docling is still reading, tell the user and call `convert_to_xrechnung` again with the same path after about 30 seconds. When Docling's text is returned, compare the fields with it and fix them with `build_xrechnung`. If the tool returns page images instead, read the fields from them yourself, then call `build_xrechnung` with `file` set to the scan. Never invent values that are not on the document. If the user asks for Docling or for you to read a file, pass `reader: "docling"` or `reader: "claude"`.
5. If fields are missing (e.g. seller VAT ID, IBAN, e-mail addresses), ask the user for the values, then call `build_xrechnung` with the corrected fields and `file` set to the XRechnung XML from the result. It overwrites that XML in place; never ask for or create copies.
6. The XRechnung is saved next to the invoice with the same name (`Rechnung.pdf` → `Rechnung.xml`). Give that path. Reports are in the overview.
7. The user can also fill in fields directly in the result view and press "Neu erstellen und prüfen"; continue from the new state that the view reports.
8. When the user asks for an overview, a list of invoices or "the UI", call `open_xrechnung_overview` (with `browser: true` in Claude Code or when they want it in the browser).
