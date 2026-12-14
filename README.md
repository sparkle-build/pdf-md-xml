# XRechnung Validator for Claude: install and use

XRechnung Validator turns invoices into valid German e-invoices (XRechnung 3.0). It accepts PDF, photo, CSV or XML
files. Every result is checked twice: by the official KoSIT validator, and by a second validator that uses the same
KoSIT rules. Everything runs on your computer, and your invoices are not uploaded anywhere.

## 1. What you need
- **Claude Desktop** (macOS or Windows), signed in. The extension does not run on claude.ai in the browser or in the
  mobile apps.
- **Java 11 or newer**, recommended. The official KoSIT validator runs on Java. If Java isn't installed, the extension
  downloads a Java runtime (Eclipse Temurin, about 50 MB) once on first use. That needs internet access.
  - To check whether you have Java, open a terminal and run `java -version`.
  - To install Java yourself, get it from https://adoptium.net (choose "Temurin 21 LTS").
- **For scans and photos (optional): Docling.** The extension uses whichever of these is available:
  - A Docling you installed yourself, which works best and runs on every Mac and PC. You need Python 3.10+; then
    run `pip install docling` in a terminal.
  - The **built-in** Granite-Docling model. It works on Macs with Apple silicon (M1 or newer) and on Windows PCs.
    It needs no install, but on first use it downloads the model (several hundred MB) from Hugging Face.

  Without Docling, Claude reads scans from the page images itself.
- Two files from the [Releases page](https://github.com/sparkle-build/pdf-md-xml/releases) (latest version):
  - `xrechnung-validator-<version>.mcpb` (the extension)
  - `xrechnung-skill.zip` (the skill)

  The repository is private. If you can't open the link, ask the person who shared it to send you the two files.

## 2. Install the extension
1. If an older version is installed, remove it first. Go to Claude Desktop → **Settings → Extensions**, then remove
   **XRechnung Validator**, or an older name such as **pdf-md-xml** or **XRechnung Converter & Validator**.
2. Double-click `xrechnung-validator-<version>.mcpb`. Or go to **Settings → Extensions → Advanced settings →
   Install extension…** and pick the file.
3. Confirm the installation. Make sure the extension is switched **on**.
4. Restart Claude Desktop.

## 3. Install the skill
The skill teaches Claude the steps: convert, report both verdicts, ask only for missing values, and rebuild.
1. In Claude, go to **Settings → Capabilities → Skills** and click **Upload skill**.
2. Pick `xrechnung-skill.zip`. Don't unzip it.
3. Make sure the skill **xrechnung** is switched on.

If you had an older `xrechnung` skill, delete it first, or replace it with the new upload.

### Claude Code and Cowork: install as a plugin instead
In Claude Code (v2.1.324 or newer) or Cowork, one plugin brings both the skill and the validator tools, so you skip
sections 2 and 3:
```
/plugin marketplace add sparkle-build/pdf-md-xml
/plugin install xrechnung@xrechnung-tools
```
Then start it with `/xrechnung:xrechnung <file or folder>`, or just ask in plain words. To get new versions, run
`/plugin marketplace update xrechnung-tools`. The repository is private, so your git must be signed in to GitHub with
access to it (for example via `gh auth login`). Java and Docling work the same way as described in section 1.

## 4. Use it
In a new chat in Claude Desktop, type `/xrechnung` followed by the file or folder. Or just ask in plain words:

```
/xrechnung /Users/me/Rechnungen/Schlussrechnung 17.pdf
Make an XRechnung from ~/Rechnungen/Schlussrechnung 17.pdf
Convert all invoices in ~/Rechnungen to XRechnung
Validate ~/Downloads/rechnung.xml
```

Use the full path of the file. On a Mac, you can drag the file into Terminal to see its path, or right-click it,
hold ⌥ and choose "Copy … as Pathname". On Windows, Shift + right-click the file and choose "Copy as path".

**One file:** Claude converts it, and the result appears right in the chat. You see:
- the verdict of the official KoSIT validator and of the app validator (green = valid, red = invalid);
- the list of errors;
- the invoice fields, with the fields that cause errors marked in red;
- a preview of the generated PDF.

**A whole folder:** every invoice in the folder is converted, and the chat shows a table with valid/invalid for each
file. The same table is saved as `Zusammenfassung.csv` in the folder; it opens in Excel. Files that were already
converted are skipped.

**Scans and photos** (PNG/JPG, or PDFs without selectable text) are read with **Docling** (see step 1). Reading
takes from a few seconds to a few minutes per page. The very first run also downloads the model. While Docling is
working, Claude says so and checks again a little later. Claude then compares the fields with the text Docling
read, and corrects them.

Without Docling, Claude reads the page images itself. Either way, check the values, because scans can be misread.
Claude asks you for anything that isn't on the document.

**Choosing the reader:** for a PDF whose text is read badly, you can ask "use Docling for this file". If you'd
rather Claude read the images, ask "read the scan yourself".

## 5. Fix missing fields
Invoices are often rejected because a value isn't on the document. Typical examples are the buyer's e-mail address
(BT-49), the seller's e-mail address (BT-34), the Leitweg-ID (BT-10), the IBAN (BT-84) or the seller's VAT ID
(BT-31). You have two ways to add them:
- **In the chat view:** open "Fehlende Angaben ergänzen", fill in the red fields and click **Neu erstellen und
  prüfen**. The XRechnung is rebuilt and checked again by both validators.
- **By telling Claude**, for example: "The buyer's e-mail is rechnung@gemeinde.example and the Leitweg-ID is
  991-12345-67". Claude rebuilds the XRechnung and checks it again.

Repeat until both validators show **gültig** (valid). The official KoSIT verdict is the one that counts.

## 6. What gets saved
For `Rechnungen/Schlussrechnung 17.pdf`, a folder with the same name is created next to it:
```
Rechnungen/
  Schlussrechnung 17.pdf             your original (unchanged)
  Schlussrechnung 17/
    Schlussrechnung 17.xml           the XRechnung, to send or upload
    Schlussrechnung 17.pdf           readable invoice with the XML attached
    Pruefbericht-KoSIT.html          report of the official KoSIT validator
    Pruefbericht-App.html            report of the app validator
    Rechnungsdaten.json              the extracted fields
  Zusammenfassung.csv                only when a whole folder was converted
```
Send or upload the **.xml** file. That file is the XRechnung.

## 7. Troubleshooting
| Problem | What to do |
|---|---|
| `/xrechnung` doesn't appear | Check that the skill is uploaded and switched on (step 3). Start a new chat. You can also just ask "make an XRechnung from …". |
| Claude says the XRechnung tools are missing | Check that the extension is installed and switched on (step 2), then restart Claude Desktop. |
| "KoSIT validator: not run" | Java is missing, and the Java download wasn't possible (for example, offline or behind a company proxy). Install Java 11+ from https://adoptium.net and restart Claude Desktop. Until then, only the app validator's result is shown, and it is not official. |
| The first check takes a while | On first use, Java starts and may be downloaded. That takes about 10–60 s once. Later checks take a few seconds. |
| No result view in the chat, only text | The view needs a current Claude Desktop, so update the app. The text result contains the same information. |
| "Could not convert …" | Check the path, including spaces and umlauts. Supported files are PDF, PNG, JPG, WebP, CSV, XML, TXT and MD. |
| A scan stays at "Docling liest noch" | The first run downloads the model, which can take several minutes. Ask Claude to try again in a minute. If it doesn't finish, ask "read the scan yourself". |
| "Docling is not available on this computer" | On an Intel Mac or Linux, install Docling: `pip install docling`. Then restart Claude Desktop. Or let Claude read the scan. |
| Values read wrong from a PDF | Correct them in the chat view or tell Claude. Always check the fields before you send an invoice. |
| Two versions of the extension or skill | Remove the old ones (step 2.1 and step 3). Otherwise Claude may use outdated tools. |

## 8. Uninstall
- **Extension:** Settings → Extensions → XRechnung Validator → Remove.
- **Skill:** Settings → Capabilities → Skills → xrechnung → Delete.
- **Cached files:** the Java runtime, the validator and the Docling model are cached in the user cache folder. You
  can delete that folder:
  - macOS: `~/Library/Caches/pdf-md-xml`
  - Windows: `%LOCALAPPDATA%\pdf-md-xml`

---
Developers: build, architecture, validators and the release process are in [docs/INSTALL.md](docs/INSTALL.md).
Licence: MIT for this repository's code ([LICENSE](LICENSE)); the bundled KoSIT validator and configuration are Apache-2.0, SaxonJS is under the Saxonica licence.
