# XRechnung Validator: developer guide

This repository holds two things:
- **The Claude Desktop extension** (`xrechnung-validator-<version>.mcpb`). It converts invoices (PDF, scans and
  photos, CSV, XML, Markdown) to **XRechnung 3.0 (UBL 2.1)**, validates them with two validators, and shows the
  results inside the chat.
- **The skills** `xrechnung` and `uebersicht` (`skills/`). They tell Claude how to use the extension's tools.
- **A Claude plugin marketplace** (`.claude-plugin/`, `agents/claude/`) that bundles the skill and the extension's
  MCP server for Claude Code and Cowork. `agents/` is where other agent formats will go.

There is no web app and no server outside the extension. For installation and use, see the
[README](../README.md) (short) and the [user guide](USER-GUIDE.md).

```bash
npm install
npm test                 # vitest: KoSIT pipeline, conversions, PDF round trip, DocTags, both validators
npm run typecheck        # tsc over src/, extension/, test/
npm run pack:extension   # -> build/xrechnung-validator-<version>.mcpb
npm run pack:skill       # -> build/xrechnung-skill.zip
npm run pack:plugin      # -> plugins/claude/ (needs the .mcpb from pack:extension)
npm run publish:plugin   # pack:extension + pack:plugin; then commit plugins/ and push
                         # pack:plugin also writes build/xrechnung-plugin-<version>.zip (Upload plugin)
npm run release:assets   # extension, skill and plugin
XRECHNUNG_TESTSUITE=…/xrechnung-testsuite/src/test/business-cases/standard npx vitest run test/testsuite.test.ts
```
`npm run kosit` compiles the KoSIT stylesheets to SaxonJS SEF files in `build/engine`. It runs automatically
before the tests and before packing. The first run takes about 45 s; later runs use the cache.

## Making a release
```
npm run release:assets
gh release create v<version> build/xrechnung-validator-<version>.mcpb build/xrechnung-skill.zip build/xrechnung-plugin-<version>.zip --title "XRechnung Validator <version>" --notes-file README.md
git add plugins/claude && git commit -m "Plugin <version>" && git push
```
Before a release, bump `version` in `package.json`; the plugin takes the same version. After the release, run
`npm run publish:plugin` and commit and push `plugins/claude/`, so Claude Code users get the new version too.

## Two validators on every check
Every validation runs twice, and the results are shown side by side:

1. **The official KoSIT validator** ([itplr-kosit/validator](https://github.com/itplr-kosit/validator) 1.6.3,
   Java). It runs the unmodified XRechnung 3.0.2 configuration, and its result is the one that counts. The
   extension runs it as a local daemon on 127.0.0.1 (`src/node/kosit-java.ts`).
2. **The app's own validator** (`src/core/validator.ts`, TypeScript). It runs the same KoSIT configuration with
   SaxonJS and libxml2 (xmllint-wasm), so it also works when Java is missing.

Any difference in verdict, scenario or findings (rule id and level) is flagged.
- **Agreement:** all 66 official test-suite samples give identical results in both validators, both as-is and after
  conversion (`test/kosit-java.test.ts`).
- **Two app bugs found this way and fixed:**
  - SaxonJS's big-integer `mod` broke the IBAN check (BR-DE-19/20).
  - The app had derived finding levels itself instead of taking them from the report.

**Java:** the extension needs version 11 or newer. It looks in JAVA_HOME, on PATH and, on macOS, via `java_home`.
If it finds none, it downloads an Eclipse Temurin JRE 21 once (about 50 MB, from Adoptium) into the user cache
folder:
- macOS: `~/Library/Caches/pdf-md-xml`
- Windows: `%LOCALAPPDATA%\pdf-md-xml`
- Linux: `~/.cache/pdf-md-xml`

The KoSIT jar is bundled with the extension. For the tests, it is downloaded once from Maven Central and its
sha256 is checked. The first check starts Java, which takes about 10 s. After that, each check takes well under a
second.

### What the KoSIT XSDs are, and what is validated
The XSDs in [`itplr-kosit/validator/src/main/model/xsd`](https://github.com/itplr-kosit/validator/tree/main/src/main/model/xsd)
are the validator's own *framework* schemas, not invoice schemas:
- `scenarios.xsd` checks the configuration at start-up.
- `createReportInput.xsd` (with `svrl-kosit.xsd` and `xml.xsd`) checks the intermediate result of every run.

The invoice rules come from **KoSIT validator-configuration-xrechnung v2026-08-31 (XRechnung 3.0.2)**, vendored
in `kosit/config`. `src/core/validator.ts` ports the Java `DefaultCheck` pipeline:
1. scenario match
2. XSD
3. Schematron (skipped after schema errors)
4. createReportInput
5. report XSL, which gives accept/reject and the official HTML *Prüfbericht*

Results on the [XRechnung test suite](https://github.com/itplr-kosit/xrechnung-testsuite):
- **66/66** "standard" samples are accepted as-is.
- **54/66** stay valid after conversion. The other 12 use features the converter does not carry over (see the
  limits below).

### Where the app validator differs from the Java validator
- **Same rules, different engines.** SaxonJS replaces Saxon-HE (Java), and libxml2 replaces Xerces. Results match
  on the test suite, but these are different implementations, so a rare edge case could differ. That is why both
  validators run.
- **Two patched stylesheets.** These apply to the app validator only; the Java validator uses the originals.
  - `xr:checkIBAN` computes `xs:integer(<up to 34 digits>) mod 97`, which SaxonJS gets wrong. The patched copy
    computes the same value in 7-digit steps.
  - `default-report.xsl` contains one schema-aware pattern (`element(*, xs:base64Binary)`) that SaxonJS cannot
    compile. The build swaps it for an element-name match. This only changes how embedded attachments are
    shortened in the HTML report, not the verdict.

## Reading invoices
Tools take an optional `reader`:

| reader | What it does |
|---|---|
| `auto` (default) | Uses the embedded e-invoice XML if there is one. Otherwise it uses the PDF's text layer. For scans and photos, it uses Docling if Docling is available, and otherwise Claude reads the page images. |
| `text` | Uses the PDF text layer only. |
| `docling` | Uses Docling for any file. Use it when the text layer reads a PDF badly. |
| `claude` | Returns the page images, and Claude reads them itself. |

| Input | How it is read |
|---|---|
| UBL / CII invoice XML | Validated **as received** (reported separately), then read into the model and written again as XRechnung UBL. |
| PDF with embedded e-invoice XML (ZUGFeRD / Factur-X / this extension's output) | The embedded XML is used directly. |
| PDF with a text layer | Text-layer reader (`src/core/pdflayout.ts`). It regroups words, by their positions, into rows and columns. It reads labelled fields, the sender line and address window, positions by *quantity × price = total* (including continuation lines and negative positions), discounts, prepayments and the VAT rate. It checks the stated amount due against the recomputed one. Construction layouts are supported (Schlussrechnung → type 877). It scored 100 % on the synthetic construction invoice in `test/samples` and on an 8-page Schlussrechnung (18 fields, 33 positions, 6 amounts). |
| Scans and photos (PNG/JPG, PDFs without a text layer) | Docling, see below. Without Docling, Claude reads the page images (first 4 pages, at most 2000 px; `src/node/page-images.ts`). |
| CSV | One row per line item with the invoice columns repeated, or two-column key/value. Separators `,` `;` tab `\|`; German or English headers. |
| Markdown / text, any other XML | Labelled-field heuristics. XML element names are mapped through a German/English synonym table. |

### Docling (`src/node/docling.ts`)
The extension picks the first of these that is available:
1. **A locally installed Docling.** This is the `docling` command from `pip install docling`, found on PATH, in
   Homebrew, in `~/.local/bin` or in `~/Library/Python/*/bin`. It runs
   `docling FILE --to md --image-export-mode placeholder` and reads PDFs and images with Docling's own layout
   model and OCR. It is the most complete option, and it also works on Intel Macs and Linux.
2. **Built-in Granite-Docling-258M.** This is the ONNX model, run with transformers.js on onnxruntime-node (CPU).
   - The extension ships the onnxruntime binaries for **macOS on Apple silicon and Windows x64** only. Image
     resizing uses sharp's WebAssembly build.
   - The model is downloaded once from Hugging Face (`onnx-community/granite-docling-258M-ONNX`) into
     `<cache folder>/models`. Expect several hundred MB, and up to a few minutes per page on CPU.
   - It works on page images: the largest image of each page of a scan, or a photo. For PDFs with a text layer, use
     the text reader or the installed docling command.

Docling turns a page into DocTags, which `src/core/doctags.ts` converts to Markdown. The same field heuristics as
for any Markdown then apply. These heuristics are weaker than the text-layer reader, so the tool also passes the
Docling text to Claude. Claude compares the fields with it and corrects them with `build_xrechnung`.

**Runs in the background.** A run can take longer than an MCP tool call may wait. `convert_to_xrechnung` therefore
waits up to 45 s and otherwise returns "Docling is still reading". The next call for the same file picks up the
result. Runs are queued one at a time. A folder run waits up to 40 s in total and lists unfinished scans as
"Docling liest im Hintergrund"; running it again picks them up. If Docling fails, the scan falls back to Claude
reading the page images, and the reason is shown.

### Limits of the converter (the validators have none of these)
- **Covered:**
  - parties, addresses, VAT IDs, contacts
  - dates, invoice period
  - Leitweg-ID, order and project reference
  - SEPA credit transfer, payment terms (including `#SKONTO#`)
  - line items with VAT categories S/Z/E/AE/K/G/O
  - document-level allowances/charges, prepaid amounts
- **Not carried over yet:** card and direct-debit payment details, seller identifiers (BT-29/30), attachments.
- **Output format:** always a UBL Invoice, never a CreditNote. The rebuilt PDF is a normal PDF with the XML
  attached, not a PDF/A-3 ZUGFeRD container.
- **Buyer reference:** if no Leitweg-ID is found, the order or project number is used as BT-10, and a note says so.
- Text extraction from arbitrary PDFs and scans is heuristic. Always review the fields before sending an invoice.

## The extension
Claude Desktop runs the MCP server with its built-in Node, in an Electron utility process. The server is
`extension/server.ts`, bundled with esbuild. pdf.js does not treat the utility process as Node, so it gets its
worker module through `globalThis.pdfjsWorker`.

| Tool | What it does |
|---|---|
| `convert_to_xrechnung(path, reader?)` | Converts one file and saves the XRechnung next to it (see the output layout). |
| `convert_folder_to_xrechnung(path, recursive?)` | Converts every invoice in a folder. XRechnungen the extension wrote (known from the store, or named `*-xrechnung.xml`) and output folders of versions before 0.9 are skipped. |
| `validate_xrechnung(path)` | Checks a UBL/CII XML as-is with both validators. Writes nothing next to it; reports go to the store. For an XRechnung the extension wrote, the entry keeps its source and fields. |
| `build_xrechnung(invoice, file)` | Builds from (corrected) fields, for example a missing buyer e-mail or Leitweg-ID, or fields read from a scan. `file` is the XRechnung XML (overwritten in place) or the original invoice (its XML goes next to it). |
| `open_xrechnung_overview(browser?, search?)` | The overview of every invoice in the store, in the view; writes `Uebersicht.html` and with `browser` opens it in the default browser. |
| `show_xrechnung(xml)` | App-only: one invoice from the overview, as the view last showed it. |
| `read_invoice_pdf(path)` | App-only (hidden from Claude), for the view's PDF preview. Returns only PDFs the extension wrote. |
| prompts `xrechnung(file)`, `uebersicht` | The flows as MCP prompts. In Claude Desktop they are in the **+** menu, because Desktop does not list MCP prompts as slash commands. For `/xrechnung`, use the skill. |

**In-chat view.** Every tool's result is rendered as an [MCP App](https://modelcontextprotocol.io/docs/extensions/apps):
`ui://xrechnung-validator/ergebnis.html`, with its source in `extension/view/`. The view shows:
- both verdicts, whether they agree, and the findings;
- the fields, with the ones named in errors marked red. *Neu erstellen und prüfen* calls `build_xrechnung` and then
  `updateModelContext`, so Claude knows what changed;
- a pdf.js preview of the generated PDF;
- for a folder and for the overview, a table; a click opens that invoice (`show_xrechnung`). *Übersicht* and
  *Im Browser öffnen* are on every result.

Tools return `structuredContent` for the view, plus the same result as text for hosts without MCP Apps, such as
Claude Code.
- The pack script inlines `view.ts`, the ext-apps client and pdf.js into one HTML file, because the host's
  sandboxed frame loads no outside scripts.
- The frame does not allow form submission, so the view uses buttons, not a `<form>`.

**Output layout.** Next to the invoice only the XRechnung is written, so that edits through the chat never add files:
```
Rechnungen/
  Schlussrechnung 17.pdf       the input (unchanged)
  Schlussrechnung 17.xml       XRechnung 3.0 (UBL); build_xrechnung overwrites it in place, no backups or versions
```
- For an XML input the XRechnung is `<name>-xrechnung.xml`.
- For CSV, text and photo inputs, the readable PDF (with the XML attached) is written next to it as `<name>.pdf`.

Everything else goes to the store (`extension/store.ts`): `~/Library/Application Support/xrechnung-validator` on
macOS, `%APPDATA%\xrechnung-validator` on Windows, `~/.local/share/xrechnung-validator` on Linux, or
`$XRECHNUNG_STORE`:
```
Uebersicht.html                       the overview page (extension/board.ts), rebuilt after every run
Rechnungen/<name>-<hash of the XML path>/
  Eintrag.json                        source, XML path, verdicts, the view data (for the overview)
  Rechnungsdaten.json                 extracted fields (input for build_xrechnung)
  Pruefbericht-KoSIT.html             official KoSIT validator (Java)
  Pruefbericht-App.html               app validator
  <name>.pdf                          readable invoice with the XML attached (PDF and XML inputs)
```
The overview follows ponytail's board: a self-contained local HTML page with search, a status filter and file links.
Names are kept as they are, including umlauts and spaces. Characters that are not allowed on Windows, macOS or
Linux are replaced with `_`.

**What the .mcpb contains** (about 75 MB):
- the bundled server and view;
- `engine/`, the output of `npm run kosit`;
- the official KoSIT jar and the unmodified XRechnung configuration;
- these runtime packages, unmodified:
  - SaxonJS and xmllint-wasm;
  - pdf.js (legacy build only);
  - transformers.js (Node build only);
  - onnxruntime-node (macOS arm64 and Windows x64 binaries only);
  - sharp (WebAssembly build).

## The band (Claude Code mod)
`agents/claude/band/register.tsx` draws one line above the prompt (`ui.render` for `AbovePrompt`), modelled on
ponytail's band: valid/invalid counts and the missing fields of the latest incomplete invoice. **Ergänzen** runs
`/xrechnung:xrechnung` with a request to ask for those fields; **Übersicht** opens the live overview (the URL in
`<store>/live.json`) or else `Uebersicht.html`. Details stay in the overview. It reads the store's `Eintrag.json`
files at `session.start` and after each turn and never writes to the store. Its state type is in `band/types.d.ts`
(named by `"types"` in plugin.json); `agents/claude/band.json` lists the module. The plugin build copies both to
`plugins/claude/hooks/`. Mods run only in Claude Code (terminal, Desktop Code tab) and in most Cowork tasks, never in chat.

## The live overview page
`extension/live.ts` runs a small HTTP server on 127.0.0.1 (random port) inside the MCP server and writes its URL to
`<store>/live.json`. Every request needs the random token in the URL and the server's own Host header. `GET /` is
the overview with inputs for the missing fields (`missingFields` in `extension/view/fields.ts`, from the rule IDs and
BT numbers in the errors); `POST /api/save` merges the typed fields into `Rechnungsdaten.json`, rebuilds through the
same path as `build_xrechnung`, checks with both validators and overwrites the XML in place.
`open_xrechnung_overview` with `browser` opens this page.

Tests: `agents/claude/tests/band.test.tsx`, run with `claude plugin test` in a copy of `plugins/claude` that has the
`tests/` folder. Hooks are disabled in Claude's cloud sessions, so run them on a local machine.

## The skills
`skills/xrechnung/SKILL.md` (convert and validate) and `skills/uebersicht/SKILL.md` (the overview) are the sources.
- **`xrechnung-skill.zip`** (`npm run pack:skill`) holds `xrechnung`, uploaded in Claude → Settings → Capabilities → Skills.
- **The Claude plugin** holds both (next section): `/xrechnung:xrechnung` and `/xrechnung:uebersicht`.

## The Claude plugin and marketplace
The repository is a Claude Code plugin marketplace (modelled on
[ponytail](https://github.com/dietrichgebert/ponytail)): `.claude-plugin/marketplace.json` names the marketplace
`xrechnung` with one plugin, `xrechnung`.

The plugin needs the built `.mcpb` (about 75 MB, with node_modules). It is generated into **`plugins/claude/`**,
which is committed to main, and the marketplace entry points there (`"source": "./plugins/claude"`):
```
.claude-plugin/plugin.json   from agents/claude/plugin.json, version from package.json
.claude-plugin/icon.png      from agents/claude/assets/icon.png
skills/xrechnung/, uebersicht/ from skills/
xrechnung-validator.mcpb     the extension; plugin.json "mcpServers" points at it
README.md, LICENSE
```
`npm run pack:plugin` builds it; don't edit `plugins/claude/` by hand. Each new `.mcpb` adds about 75 MB to the git
history, so rebuild it only for releases. Claude Code (v2.1.324+) extracts the `.mcpb` to `~/.claude/plugins/mcpb/` and starts its
server as `plugin:xrechnung:xrechnung-validator`. Check with `claude plugin validate plugins/claude` and
`claude plugin validate .`.

Users install it with:
```
/plugin marketplace add sparkle-build/pdf-md-xml
/plugin install xrechnung@xrechnung
```
**Claude chat and Cowork** read plugins from the claude.ai account: Customize → Plugins → Add → Add marketplace
(`sparkle-build/pdf-md-xml`; a private repository needs the Claude GitHub App), or Upload plugin with
`xrechnung-plugin-<version>.zip` (up to 200 MB). A plugin added there also syncs to Claude Code. What each surface
loads ([platform support](https://claude.com/docs/plugins/platform-support)):

| | Chat (web, Desktop, mobile) | Cowork (on the computer) | Claude Code |
|---|---|---|---|
| skills | yes | yes | yes |
| the `.mcpb` MCP server | **no**: local MCP servers are ignored in chat | yes | yes |

So in chat, the validator tools come from the Claude Desktop extension (the same `.mcpb`, installed under
Settings → Extensions), and the plugin replaces only the skill upload. To add another agent (Codex, Cursor, Gemini …), add `agents/<agent>/` with
its manifest and a target in `scripts/pack-plugin.mjs`; see `agents/README.md`.

## Layout
```
extension/server.ts          MCP server (tools, prompt, view resource, readers)
extension/view/              in-chat result view (MCP App): view.html, view.ts, data.ts
extension/store.ts           the extension's own folder: entries, reports, overview
extension/board.ts           Uebersicht.html (the overview page)
skills/                      the xrechnung and uebersicht skills (source of xrechnung-skill.zip and of the plugin's skills)
agents/claude/               Claude plugin manifest and icon; agents/README.md for other agents
plugins/claude/              the built Claude plugin (generated by npm run pack:plugin, committed)
.claude-plugin/              plugin marketplace manifest (plugin source: ./plugins/claude)
src/core/                    converter and validator core
  validator.ts, kosit.ts     KoSIT check pipeline; KoSIT report parsing and comparison
  model.ts, num.ts           invoice model, totals, VAT breakdown, decimals
  ubl.ts, readers.ts         XRechnung UBL writer; UBL / CII readers
  ingest.ts                  CSV, generic XML, text/Markdown heuristics, dates
  pdflayout.ts, pdf.ts       text-layer reader (word positions), PDF attachments
  doctags.ts                 DocTags (Granite-Docling output) → Markdown
  render.ts                  invoice PDF (pdf-lib) with the XML attached
  pipeline.ts                glue, gap-filling notes, scan detection
src/node/                    Node parts:
  engines.ts                 SaxonJS, xmllint-wasm, pdf.js for the core
  kosit-java.ts              the official KoSIT validator as a daemon, Java lookup and download
  docling.ts                 Docling: installed command or built-in Granite-Docling, background runs
  page-images.ts             page images of scans (for Docling and for Claude)
scripts/build-kosit.mjs      compiles the KoSIT XSLTs to SEF and copies the XSDs to build/engine
scripts/pack-extension.mjs   builds the .mcpb
scripts/pack-skill.mjs       builds xrechnung-skill.zip
scripts/pack-plugin.mjs      builds (and with --publish pushes) the Claude plugin
kosit/framework-xsd          the validator's XSDs (Apache-2.0, itplr-kosit/validator)
kosit/config                 XRechnung 3.0.2 validator configuration (Apache-2.0)
test/                        vitest; test/samples has two official test-suite files (Apache-2.0) and synthetic samples
```

## License
MIT, see [LICENSE](../LICENSE), for the code in this repository. Bundled third-party parts keep their own
licences:
- the KoSIT validator, its XSDs and the XRechnung configuration: Apache-2.0;
- SaxonJS: the Saxonica licence;
- onnxruntime, transformers.js and sharp: MIT or Apache-2.0;
- Granite-Docling: Apache-2.0 (downloaded, not bundled).
