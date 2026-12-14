---
name: uebersicht
description: Show the overview of all invoices the XRechnung Validator has converted or validated (verdicts, errors, amounts), to open and edit one. Use when the user asks for the XRechnung overview, list or UI.
---

Call `open_xrechnung_overview` of the XRechnung Validator tools. Pass `browser: true` when the user wants it in the browser, or when the chat cannot show the view (Claude Code). Pass `search` when the user names an invoice, seller or buyer.

In Claude Desktop the overview appears as a view inside the chat: the user can click an invoice to see its result and edit its fields there. Keep your text to one line with the number of invoices and how many are valid. Otherwise list the invoices that are not valid, with their errors, and give the path of the overview page.

If the tools are missing, tell the user to install the extension file `xrechnung-validator-<version>.mcpb` from https://github.com/sparkle-build/pdf-md-xml/releases in Claude Desktop (Settings → Extensions).
