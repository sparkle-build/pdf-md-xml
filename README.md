# pdf-md-xml: XRechnung converter & validator (browser-only)

A Vite + TypeScript web app that runs **entirely in the browser**. Drop in an invoice as **PDF, PNG/JPG, CSV or any
XML**: it is converted to an **XRechnung 3.0 e-invoice (UBL 2.1)**, validated the way the official KoSIT validator
does it, and the invoice **PDF is regenerated** for preview, with the XML attached so the PDF can be dropped in
again. No server: nothing leaves the device. The only outside download is the Granite-Docling model,
and only if Docling is used.

```bash
npm install
npm run dev        # http://localhost:5173 (compiles the KoSIT stylesheets on first run, ~45 s, then cached)
npm run build      # static site in dist/ (host it anywhere, or `npm run preview`)
npm run pack:extension   # Claude Desktop extension -> build/xrechnung-validator-<version>.mcpb
npm test           # vitest: KoSIT pipeline, conversions, PDF round trip, DocTags
XRECHNUNG_TESTSUITE=…/xrechnung-testsuite/src/test/business-cases/standard npx vitest run test/testsuite.test.ts
```

## Two validators on every check
Every validation runs twice, and the results are shown side by side:

1. **The official KoSIT validator** ([itplr-kosit/validator](https://github.com/itplr-kosit/validator) 1.6.3, Java),
   running the unmodified XRechnung 3.0.2 configuration. Its result is the authoritative one.
2. **The app's own validator**, which runs the same KoSIT configuration with SaxonJS and libxml2 (see below). It is
   the only one that works on a plain static host.

Any difference in verdict, scenario or findings (rule id and level) is flagged.
- **Agreement:** all 66 official test-suite samples, plus all of them after conversion, give identical results in
  both validators (`test/kosit-java.test.ts`).
- **Two app bugs found this way and fixed:**
  - SaxonJS's big-integer `mod` broke the IBAN check (BR-DE-19/20).
  - The app had derived finding levels itself, instead of taking them from the report.

**Where the KoSIT validator runs.** Java cannot run in a browser, so a local server runs it as a daemon on 127.0.0.1:
the Claude extension (every tool), or `npm run dev` / `npm run preview` (`/api/kosit`).
On a static host the UI says the official check could not run.

**What users need:** Java 11 or newer.
- If it is installed (JAVA_HOME, PATH or the macOS java_home), it is used.
- Otherwise the extension downloads an Eclipse Temurin JRE 21 once (about 50 MB, from Adoptium) into the user cache
  folder.
- The KoSIT jar itself is bundled with the extension. In dev it is downloaded once from Maven Central, with its
  sha256 checked.
- The first check starts Java (about 10 s); after that each check takes well under a second.

## What runs where (app validator and UI: all client-side)
| Step | Library |
|---|---|
| PDF text layer, rendering, attachments | pdf.js (`pdfjs-dist`) |
| Scans / images → Markdown | **Granite-Docling-258M on WebGPU** (`@huggingface/transformers`), DocTags → Markdown in `src/core/doctags.ts` |
| XML Schema (UBL 2.1, CII D16B, KoSIT framework XSDs) | libxml2 compiled to WebAssembly (`xmllint-wasm`) |
| Schematron (EN 16931 + XRechnung 3.0.2) and the report XSL | SaxonJS 2.7, running the KoSIT XSLTs precompiled to SEF by `xslt3` at build time |
| Invoice model, UBL writer, UBL/CII readers, money | TypeScript + `decimal.js-light` (no floats) |
| Rebuilt invoice PDF with the XML attached | `pdf-lib` |

## What the KoSIT XSDs are, and what is validated
The XSDs in [`itplr-kosit/validator/src/main/model/xsd`](https://github.com/itplr-kosit/validator/tree/main/src/main/model/xsd)
are the validator's own *framework* schemas, not invoice schemas: `scenarios.xsd` checks the configuration at
start-up, `createReportInput.xsd` (+ `svrl-kosit.xsd`, `xml.xsd`) checks the intermediate result of every run.
The invoice rules come from **KoSIT validator-configuration-xrechnung v2026-08-31 (XRechnung 3.0.2)**, vendored
in `kosit/config`. `src/core/validator.ts` ports the Java `DefaultCheck` pipeline: scenario match → XSD →
Schematron (skipped after schema errors) → createReportInput → report XSL → accept/reject and the official HTML
*Prüfbericht*.

Checked against the [XRechnung test suite](https://github.com/itplr-kosit/xrechnung-testsuite): all **66/66**
"standard" samples are accepted as-is. **54/66** stay valid after conversion through the editable model; the other
12 use features the converter does not carry over (see the limits below).

### Where the browser differs from the Java KoSIT validator
- **Same rules, different engines.** Saxon-HE (Java) is replaced by SaxonJS and Xerces by libxml2. Results
  match on the test suite, but these are different implementations, so a rare edge case could differ.
- **Two patched stylesheets (app validator only; the Java validator uses the originals).**
  - `xr:checkIBAN` computes `xs:integer(<up to 34 digits>) mod 97`, which SaxonJS gets wrong. The patched copy
    computes the same value in 7-digit steps.
  - `default-report.xsl` contains one schema-aware pattern
  (`element(*, xs:base64Binary)`) that SaxonJS cannot compile. The build swaps it for an element-name match.
  It only affects how embedded attachments are shortened in the HTML report, not the verdict.
- **SaxonJS in the browser.** npm only ships the Node build of SaxonJS. It is copied unmodified to `public/saxon/`
  and loaded as a classic script, with small stand-ins for the Node modules it would use to load files.
  Saxonica's licence (`public/saxon/LICENSE.txt`) allows redistributing it unmodified as part of an app.
  Saxonica's dedicated browser build (`SaxonJS2.rt.js`) is a drop-in alternative.

## Readers: text layer vs Docling
Pick the reader in the upload panel: **Automatisch** (embedded XML, else the text layer, else Docling for scans),
**Textebene** or **Docling (WebGPU)**. The "Gelesener Text" tab shows what the reader saw.

- **Text layer** (`src/core/pdflayout.ts`): words with their positions are regrouped into visual rows and columns.
  It reads labelled fields, the sender line and address window, positions by *quantity × price = total*
  (with continuation lines and negative positions), discounts, prepayments and the VAT rate.
  It also checks the stated amount due against the recomputed one.
- **Docling (WebGPU)**: Granite-Docling renders each page to an image and produces DocTags. These are turned into
  Markdown and read with the same heuristics as any Markdown. It needs a WebGPU browser (current Chrome or Edge,
  Safari 26+) and downloads about 500 MB once from Hugging Face (cached by the browser).
  It is much slower than the text layer: seconds to minutes per page.

Accuracy against hand-checked ground truth:

| Document | Text layer | Docling |
|---|---|---|
| synthetic construction invoice (`test/samples`) | **100 %** | 21.9 % (earlier measurement) |
| an 8-page Schlussrechnung (18 fields / 33 positions / 6 amounts) | **100 %** | not measured |

So the text layer stays the default for PDFs that have text. Docling is meant for scans and photos.
Granite-Docling in the browser has not been measured yet.

## Conversion
| Input | How |
|---|---|
| UBL / CII invoice XML | Validated **as received** (shown separately), then read into the model and re-emitted as XRechnung UBL. |
| PDF with embedded e-invoice XML (ZUGFeRD / Factur-X / this app's output) | The embedded XML is used directly. |
| PDF with a text layer | Text-layer reader (above). Construction layouts supported (Schlussrechnung → type 877). |
| Scans, PNG/JPG/WebP | Granite-Docling (WebGPU) → Markdown → field and line-table heuristics. |
| CSV | One row per line item with the invoice columns repeated, or two-column key/value. `,` `;` tab `\|`; German or English headers. |
| Markdown / text, any other XML | Labelled-field heuristics; XML element names mapped through a German/English synonym table. |

Everything lands in an **editable form**. Validation errors link to the field (by BT number or rule id), so gaps
like a missing buyer e-mail or Leitweg-ID can be fixed and re-checked in one click. Downloads: XRechnung XML, the
rebuilt PDF and the KoSIT report.

### Limits of the converter (the validator itself has none of these)
- **Covered:** parties, addresses, VAT IDs, contacts, dates, invoice period, Leitweg-ID, order and project reference,
  SEPA credit transfer, payment terms (incl. `#SKONTO#`), line items with VAT categories S/Z/E/AE/K/G/O,
  document-level allowances/charges and prepaid amounts.
- **Not carried over yet:** card and direct-debit payment details, seller identifiers (BT-29/30) and attachments.
- **Output format:** always a UBL Invoice, never a CreditNote. The rebuilt PDF is a normal PDF with the XML
  attached, not a PDF/A-3 ZUGFeRD container.
- **Buyer reference:** if no Leitweg-ID is found, the order or project number is used as BT-10, and a note says so.
- Text extraction from arbitrary PDFs is heuristic: always review the fields before sending an invoice.

## Install (share these two files)
**Step-by-step guide for users: [docs/INSTALL.md](docs/INSTALL.md)** (requirements, install, `/xrechnung`, fixing
missing fields, troubleshooting, uninstall).

Everything is on the [Releases](https://github.com/sparkle-build/pdf-md-xml/releases) page. Each release has two files:

| File | What it is | How to install |
|---|---|---|
| `xrechnung-validator-<version>.mcpb` | The Claude Desktop extension: converter, both validators, the result view in the chat | Double-click it, or Claude Desktop → Settings → Extensions → Advanced settings → Install extension… Java 11+ is used if installed, otherwise a JRE is downloaded once. |
| `xrechnung-skill.zip` | The `xrechnung` skill, which tells Claude how to use the extension's tools (convert, report both verdicts, ask for missing values, rebuild) | Claude → Settings → Capabilities → Skills → Upload skill, and pick the zip (do not unzip it). Then type `/xrechnung` or ask for an XRechnung. |

Install the extension first: the skill only drives its tools. In Claude Code, install the skill as a plugin instead
(see [Claude Code skill](#claude-code-skill-xrechnung)).

To share the extension and skill with someone, send them the release link. The repository is private, so they need
read access to it. Otherwise, send them the two files directly.

**Making a release** (maintainers): `npm run release:assets` builds both files into `build/`. Then run:
```
gh release create v<version> build/xrechnung-validator-<version>.mcpb build/xrechnung-skill.zip --title "XRechnung Validator <version>" --notes-file docs/INSTALL.md
```

## Claude Desktop extension (.mcpb)
The same core also ships as a Claude Desktop extension. Claude Desktop runs it with its built-in Node.

**Install:** see [Install](#install-share-these-two-files).

**Results show up in the chat.** The extension has no separate window or local web page. Each tool's result is an
[MCP App](https://modelcontextprotocol.io/docs/extensions/apps) view that Claude Desktop renders inline under the
tool call (`ui://xrechnung-validator/ergebnis.html`, source in `extension/view/`):
- both verdicts (official KoSIT validator and app validator), whether they agree, and the findings;
- the invoice fields, with the fields named in the errors marked red. Edit them and press *Neu erstellen und prüfen*:
  the view calls `build_xrechnung`, shows the new result and tells Claude what changed;
- a preview of the generated PDF (pdf.js, inside the view);
- for a folder, the pass/fail table.

Hosts without MCP Apps (e.g. Claude Code) get the same result as text.

**Scans and photos.** There is no OCR in the extension (Granite-Docling needs WebGPU, i.e. a browser). For a PNG/JPG
or a PDF without a text layer, `convert_to_xrechnung` returns the page images (first 4 pages, scaled to at most
2000 px) and Claude reads the fields from them, then calls `build_xrechnung`. Claude is told not to invent values
that are not on the document.

| Tool | What it does |
|---|---|
| `convert_to_xrechnung(path, out_dir?)` | Converts one PDF (text layer or embedded XML), CSV, XML or Markdown file. The outputs go into a folder named after the file, next to it (see below). Returns both verdicts, the findings and the extracted fields. Scans and photos come back as images for Claude to read. |
| `convert_folder_to_xrechnung(path, recursive?)` | Converts every invoice in a folder (one output folder each). It writes `Zusammenfassung.csv` (`;`-separated, opens in Excel) and returns a pass/fail table. Output folders are skipped, and scans or photos are listed as "not read" (convert them one by one so Claude can read them). |
| `validate_xrechnung(path)` | Checks a UBL/CII XML as-is with both validators. Writes both reports into the file's output folder. |
| prompt `xrechnung(file)` | Runs the whole flow: convert, report both validators, ask only for missing values, rebuild until both accept. In Claude Desktop it is in the **+** menu under the extension (Desktop does not list MCP prompts as slash commands). In Claude Code it is `/mcp__xrechnung-validator__xrechnung`. |
| `build_xrechnung(invoice, out_dir)` | Rebuilds from corrected fields, e.g. after Claude adds a missing buyer e-mail or Leitweg-ID, or from the fields Claude read from a scan. Pass the invoice's output folder to update it in place. |
| `read_invoice_pdf(path)` | Only for the view's PDF preview (hidden from Claude). Returns only PDFs inside an output folder of this extension. |

Output layout for `Rechnungen/Schlussrechnung 17.pdf`:
```
Rechnungen/
  Schlussrechnung 17.pdf
  Schlussrechnung 17/
    Schlussrechnung 17.xml     XRechnung 3.0 (UBL)
    Schlussrechnung 17.pdf     readable invoice with the XML attached
    Pruefbericht-KoSIT.html    official KoSIT validator (Java)
    Pruefbericht-App.html      app validator
    Rechnungsdaten.json        extracted fields (input for build_xrechnung)
  Zusammenfassung.csv          only when a whole folder was converted
```
Names are kept as they are, including umlauts and spaces. Characters that are not allowed on Windows, macOS or
Linux are replaced with `_`.

To build it yourself, run `npm run pack:extension`, which writes `build/xrechnung-validator-<version>.mcpb`.
The extension bundles the MCP server (esbuild), the result view (one self-contained HTML file with the MCP Apps
client and pdf.js), the KoSIT data prepared by `npm run kosit` (`engine/`), the official KoSIT jar with the
unmodified XRechnung configuration, and the unmodified runtime packages SaxonJS, xmllint-wasm and pdf.js.
The browser app in this repository is not part of the extension.

## Claude Code skill (`/xrechnung`)
This repository is also a Claude Code plugin marketplace. The `xrechnung` skill (`plugins/xrechnung/`) walks Claude
through convert → report both verdicts → ask for missing values → rebuild, using the extension's tools. Install the
extension first, then in Claude Code:
```
/plugin marketplace add sparkle-build/pdf-md-xml
/plugin install xrechnung@xrechnung-tools
```
and type `/xrechnung <invoice or folder>`.

## Layout
```
index.html, src/main.ts, src/form.ts, src/rules.ts   UI
src/api.ts                 in-browser "backend": file → invoice → UBL → validation → PDF (blob URLs)
src/engines.ts             SaxonJS + xmllint-wasm + /kosit files for the validator
src/docling.ts             Granite-Docling on WebGPU
src/node/engines.ts        Node engines (extension, tests)
extension/server.ts        MCP server of the Claude Desktop extension
extension/view/            its in-chat result view (MCP App)
src/node/page-images.ts    page images of scans, handed to Claude to read
scripts/pack-extension.mjs builds the .mcpb
scripts/pack-skill.mjs     builds xrechnung-skill.zip from plugins/xrechnung/skills/xrechnung
src/core/                  environment-neutral core (browser and Node)
  validator.ts             KoSIT check pipeline
  model.ts, num.ts         invoice model, totals, VAT breakdown, decimals
  ubl.ts, readers.ts       XRechnung UBL writer; UBL / CII readers
  ingest.ts                CSV, generic XML, text/Markdown heuristics, dates
  pdflayout.ts, pdf.ts     text-layer reader (word positions), PDF attachments
  doctags.ts               DocTags → Markdown
  render.ts                invoice PDF (pdf-lib) with the XML attached
  pipeline.ts              glue, gap-filling notes
scripts/build-kosit.mjs    compiles the KoSIT XSLTs to SEF, copies XSDs and SaxonJS to public/
kosit/framework-xsd        the validator's XSDs (Apache-2.0, itplr-kosit/validator)
kosit/config               XRechnung 3.0.2 validator configuration (Apache-2.0)
test/                      vitest; test/samples has two official test-suite files (Apache-2.0) and synthetic samples
```

## License
MIT, see [LICENSE](LICENSE), for the code in this repository. Bundled third-party parts keep their own licences:
the KoSIT validator, its XSDs and the XRechnung configuration are Apache-2.0; SaxonJS is under the Saxonica licence.
