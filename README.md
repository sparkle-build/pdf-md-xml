# XRechnung Validator for Claude

Turns invoices (PDF, scan, photo, CSV, XML) into valid German e-invoices (XRechnung 3.0) and checks each one with the
official KoSIT validator. Everything runs on your computer.

## Install (Claude Code)

1. In Claude Code, run:

   ```text
   /plugin marketplace add sparkle-build/pdf-md-xml
   ```
2. Type `/plugin`, open **Discover**, select **xrechnung** and choose **Install**.
3. Start a new session.

Needs Claude Code v2.1.324 or newer and access to this private repository on GitHub. Java 11+ is recommended; if you
don't have it, the validator downloads it once.

## Use

Type `/xrechnung:xrechnung` and the file or folder, or just ask:
```
/xrechnung:xrechnung ~/Rechnungen/Rechnung 17.pdf
Convert all invoices in ~/Rechnungen to XRechnung
/xrechnung:uebersicht
```
- Claude reports both validators' verdicts and the errors, and asks you for missing values, for example the buyer's
  e-mail.
- The XRechnung is saved next to the invoice under the same name (`Rechnung 17.pdf` → `Rechnung 17.xml`). Every
  correction updates that same file.
- A band above the prompt shows how many invoices are valid and what is missing. **Ergänzen** asks for the missing
  values, **Übersicht** opens the overview in your browser, where you can also fill them in.

Details and troubleshooting: [docs/USER-GUIDE.md](docs/USER-GUIDE.md). Developers: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).
