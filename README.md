# XRechnung Validator 0.8.0 (Claude plugin)

Turns invoices into valid German e-invoices (XRechnung 3.0, UBL). It reads PDFs with a text layer or embedded
ZUGFeRD/Factur-X XML, scans and photos (with Docling), CSV and any XML. Every result is checked twice: by the
official KoSIT validator (Java, run locally) and by a second validator on the same KoSIT rules. Outputs go into a
folder next to each invoice: the XRechnung XML, a readable PDF with the XML attached, both reports and the fields.

Install in Claude Code:

```
/plugin marketplace add sparkle-build/pdf-md-xml
/plugin install xrechnung@xrechnung-tools
```

Then type `/xrechnung:xrechnung <file or folder>` or ask for an XRechnung. Needs Java 11+ (otherwise a Java runtime
is downloaded once). This branch is built by `npm run publish:plugin` from the main branch of
https://github.com/sparkle-build/pdf-md-xml; do not edit it by hand.
