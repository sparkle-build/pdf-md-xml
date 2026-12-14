---
name: xrechnung
description: Convert an invoice (PDF, image, CSV, XML or a folder of them) to XRechnung and validate it with the XRechnung Validator extension. Use when the user types /xrechnung or asks for an XRechnung.
---

Use the XRechnung Validator Claude Desktop extension (xrechnung-validator). If its tools are missing, tell the user to install the `.mcpb` from https://github.com/sparkle-build/pdf-md-xml/releases.

1. Get the invoice file or folder path from the user's message; if none is given, ask for it.
2. If it is a folder, call `convert_folder_to_xrechnung`. If it is already an XRechnung XML, call `validate_xrechnung`. Otherwise call `convert_to_xrechnung` with the path.
3. In Claude Desktop the result also appears as a view inside the chat (verdicts, findings, editable fields, PDF preview), so keep the text short. Report the result: accepted or rejected, from both validators (official KoSIT and the app's own; KoSIT's verdict counts), and list each error with its rule ID and the field that fixes it, in plain language.
4. If the file is a scan or photo, `convert_to_xrechnung` returns page images: read the fields from them, never invent values that are not on the document, then call `build_xrechnung`.
5. If fields are missing (e.g. seller VAT ID, IBAN, e-mail addresses), ask the user for the values, then call `build_xrechnung` with the corrected fields and the invoice's output folder, and validate again.
6. Give the paths of the generated XML, rebuilt PDF and Prüfbericht.
7. The user can also fill in fields directly in the result view and press "Neu erstellen und prüfen"; continue from the new state that the view reports.
