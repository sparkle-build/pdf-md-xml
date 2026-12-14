# XRechnung Validator for Claude

Turns invoices (PDF, scan, photo, CSV, XML) into valid German e-invoices (XRechnung 3.0) and checks each one with the
official KoSIT validator. Everything runs on your computer.

## Install

**Claude Desktop (chat)**, on macOS or Windows:
1. Download `xrechnung-validator-<version>.mcpb` and `xrechnung-skill.zip` from the
   [Releases page](https://github.com/sparkle-build/pdf-md-xml/releases).
2. Double-click the `.mcpb` file and confirm. It appears under **Settings → Extensions**; restart Claude Desktop.
3. **Settings → Capabilities → Skills → Upload skill**, and pick `xrechnung-skill.zip`.

   Or, instead of step 3, add the plugin: **Customize → Plugins → Add → Add marketplace**, enter
   `sparkle-build/pdf-md-xml`, then add **xrechnung**.

**Claude Code and Cowork**: one plugin brings everything.
```
/plugin marketplace add sparkle-build/pdf-md-xml
/plugin install xrechnung@xrechnung
```
In Cowork, use **Customize → Plugins → Add → Add marketplace** with `sparkle-build/pdf-md-xml`.

The repository is private, so you need access to it on GitHub. Java 11+ is recommended. If you don't have it, the
validator downloads it once.

## Use

Type `/xrechnung` and the file or folder, or just ask:
```
/xrechnung ~/Rechnungen/Rechnung 17.pdf
Convert all invoices in ~/Rechnungen to XRechnung
Show the XRechnung overview
```
- The result appears in the chat: both verdicts, the errors, and the fields, which you can fill in there.
  Or tell Claude the missing values, for example "the buyer's e-mail is rechnung@example.de".
- The XRechnung is saved next to the invoice under the same name (`Rechnung 17.pdf` → `Rechnung 17.xml`). Every
  correction updates that same file.
- **The overview** lists every invoice you have converted, in the chat or in your browser (`/xrechnung:uebersicht`
  with the plugin). In Claude Code, the plugin also shows it as a band above the prompt.

Details and troubleshooting: [docs/USER-GUIDE.md](docs/USER-GUIDE.md). Developers: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
