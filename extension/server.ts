// Claude Desktop extension (MCP over stdio).
//   convert_to_xrechnung         file (PDF with text layer / embedded XML, CSV, XML) -> NAME.xml next to it (+ reports)
//   convert_folder_to_xrechnung  the same for every invoice in a folder
//   validate_xrechnung           checks an XML as-is with the KoSIT XRechnung configuration
//   build_xrechnung              invoice JSON (e.g. corrected fields) -> updates that XRechnung in place
//   open_xrechnung_overview      every invoice handled so far, in the chat and as a local page (Uebersicht.html)
// Results are shown inside the chat as an MCP App (ui://xrechnung-validator/ergebnis.html, extension/view/): both
// verdicts, the findings, editable fields (which call build_xrechnung) and a PDF preview. Hosts without MCP Apps
// get the same result as text. Scans and photos are not OCRed here: the tool returns the page images and Claude
// reads them, then calls build_xrechnung with the fields.
// Every validation runs twice: the official KoSIT validator (Java, run as a local daemon) and the app's own engine
// (SaxonJS + libxml2 on the same KoSIT configuration). Both verdicts are reported and any disagreement is flagged.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { z } from "zod";
import { invoice as makeInvoice, totals } from "../src/core/model";
import { ScanError, build, fromDocling, processFile, validName, type Outcome } from "../src/core/pipeline";
import type { Result, Validator } from "../src/core/validator";
import { compareResults, parseKositReport, type Comparison } from "../src/core/kosit";
import { nodeDeps, nodeValidator } from "../src/node/engines";
import { KOSIT_VERSION, KositDaemon, defaultCacheDir } from "../src/node/kosit-java";
import { DoclingPending, doclingAvailable, readWithDocling } from "../src/node/docling";
import { scanPageImages, type PageImage } from "../src/node/page-images";
import type { Check, Row, ViewData } from "./view/data";
import { BOARD, DATA, REPORT_APP, REPORT_KOSIT, entries, entryBySource, entryDir, entryFor, saveEntry, storeDir, type Entry } from "./store";
import { boardHtml } from "./board";
import { FIELDS, missingFields } from "./view/fields";
import { startLive } from "./live";

declare const __VERSION__: string;
const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "dev";
// stdout is the MCP channel: keep library logging (pdf.js warnings etc.) on stderr
console.log = console.info = console.warn = console.error;
const EXT = path.resolve(__dirname, "..");
const ENGINE = path.join(EXT, "engine"); // KoSIT configuration prepared for the app's validator (npm run kosit)
const kosit = new KositDaemon({
  configDir: path.join(EXT, "kosit-config"),
  jar: path.join(EXT, "kosit", `validator-${KOSIT_VERSION}-standalone.jar`),
  log: (m) => console.error(m),
});
kosit.start().catch((e) => console.error("KoSIT validator not started:", e.message)); // warm up (Java start ~10 s)
const shutdown = () => { kosit.stop(); process.exit(0); };
process.stdin.on("end", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
process.on("exit", () => kosit.stop());

interface Dual { app: Result; kosit: Result | null; kositError: string; comparison: Comparison | null }
async function official(xml: string, app: Result): Promise<Dual> {
  try {
    const r = parseKositReport((await kosit.validate(xml)).reportXml);
    return { app, kosit: r, kositError: "", comparison: compareResults(app, r) };
  } catch (e) {
    return { app, kosit: null, kositError: (e as Error).message, comparison: null };
  }
}

let validatorP: Promise<Validator> | null = null;
const validator = () => (validatorP ??= nodeValidator(
  { saxon: require("saxon-js"), validateXML: require("xmllint-wasm").validateXML }, ENGINE));
// pdf.js is an ES module: load it with a real dynamic import (esbuild would turn import() into require()).
const importEsm = new Function("u", "return import(u)") as (u: string) => Promise<unknown>;
// Claude Desktop runs extensions in an Electron utility process (process.versions.electron, process.type "utility"),
// which pdf.js does not treat as Node: it then wants a web worker. Handing it the worker module on the main thread
// (globalThis.pdfjsWorker, pdf.js's own hook) works in both environments.
let pdfjsP: Promise<unknown> | null = null;
const esm = (p: string) => importEsm(pathToFileURL(require.resolve(p)).href);
const loadPdfjs = async () => {
  const g = globalThis as { pdfjsWorker?: unknown };
  g.pdfjsWorker ??= await esm("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const pdfjs = (await esm("pdfjs-dist/legacy/build/pdf.mjs")) as { GlobalWorkerOptions: { workerSrc: string } };
  pdfjs.GlobalWorkerOptions.workerSrc ||= pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs")).href;
  return pdfjs;
};
const deps = async () => nodeDeps(await (pdfjsP ??= loadPdfjs()));

const expand = (p: string) => path.resolve(p.replace(/^~(?=$|[\\/])/, os.homedir()));
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (t: string) => ({ ...text(t), isError: true, structuredContent: { kind: "error", title: "Fehler", message: t } satisfies ViewData });
const withView = (t: string, view: ViewData) => ({ ...text(t), structuredContent: view as unknown as Record<string, unknown> });

// ---------------------------------------------------------------- data for the in-chat view
const verdict = (r: Result) => ({
  accepted: r.accepted, scenario: r.scenario || "",
  findings: r.messages.map((m) => ({ level: m.level, code: m.code, text: m.text.slice(0, 600), source: m.source })),
});
const check = (label: string, d: Dual): Check => ({
  label, kosit: d.kosit && verdict(d.kosit), kositError: d.kositError, kositInfo: kosit.info || "",
  app: verdict(d.app), agree: d.comparison ? d.comparison.agree : null, differences: d.comparison?.differences || [],
});
function invoiceView(title: string, o: Outcome, d: Dual, orig: Dual | null, xml: string, files: string[]): ViewData {
  const t = totals(o.invoice), f = (x: { toFixed(n: number): string }) => x.toFixed(2);
  return {
    kind: "invoice", title, xml, files, pdf: files.find((x) => x.endsWith(".pdf")),
    checks: [...(orig ? [check("Hochgeladene XML (unverändert)", orig)] : []), check(orig ? "Erzeugte XRechnung" : "XRechnung", d)],
    notes: o.notes, invoice: o.invoice as unknown as Record<string, unknown>,
    totals: { net: f(t.tax_exclusive), vat: f(t.tax), gross: f(t.gross), prepaid: f(t.prepaid), payable: f(t.payable), currency: o.invoice.currency },
  };
}

function dualSummary(d: Dual) {
  const out: string[] = [];
  if (d.kosit) out.push(`KoSIT validator (official, ${kosit.info || "Java"}):\n${summary(d.kosit)}`);
  else out.push(`KoSIT validator (official, Java): NOT RUN: ${d.kositError}\n` +
    "Install Java 11+ (or allow the one-time Temurin JRE download) to get the official result. The app result below is not confirmed.");
  out.push(`App validator (SaxonJS + libxml2, same KoSIT configuration):\n${summary(d.app)}`);
  if (d.comparison) out.push(d.comparison.agree ? "Both validators agree."
    : `DISAGREEMENT between the validators (the KoSIT result is authoritative):\n${d.comparison.differences.map((x) => "- " + x).join("\n")}`);
  return out.join("\n\n");
}

function summary(r: Result) {
  const errs = r.messages.filter((m) => m.level === "error"), warns = r.messages.filter((m) => m.level === "warning");
  const line = (m: Result["messages"][number]) => `- [${m.level}] ${m.code || m.source}: ${m.text.replace(/\s+/g, " ").slice(0, 300)}`;
  return [
    `Verdict: ${r.accepted ? "ACCEPTED" : "REJECTED"} (${r.scenario || "no matching scenario"})`,
    r.recommendation, `${errs.length} error(s), ${warns.length} warning(s).`,
    ...errs.map(line), ...warns.map(line),
  ].filter(Boolean).join("\n");
}

// ---------------------------------------------------------------- output layout
// For an input "<dir>/<name>.<ext>" only the result goes next to it, and every later edit overwrites it in place:
//   <dir>/<name>.xml   the XRechnung (UBL). For an XML input: <dir>/<name>-xrechnung.xml, so the input stays as it is.
//   <dir>/<name>.pdf   readable invoice PDF with that XML attached, only for inputs that are neither PDF nor XML
//                      (CSV, text, photos); for PDF and XML inputs it goes to the extension's own folder.
// Reports, the extracted fields and the overview live in the extension's own folder (extension/store.ts).
const SUPPORTED = /\.(pdf|xml|csv|tsv|txt|md|png|jpe?g|webp|gif)$/i;
const stemOf = (file: string) => validName(path.basename(file).replace(/\.[^.]+$/, ""));
const isXml = (f: string) => /\.xml$/i.test(f), isPdf = (f: string) => /\.pdf$/i.test(f);
/** where the XRechnung of an input file goes */
const xmlFor = (source: string) => path.join(path.dirname(source), `${stemOf(source)}${isXml(source) ? "-xrechnung" : ""}.xml`);
/** where the readable PDF of an XRechnung goes */
const pdfFor = (source: string, xml: string) => isPdf(source) || isXml(source)
  ? path.join(entryDir(xml), `${path.basename(xml, ".xml")}.pdf`) : xml.replace(/\.xml$/i, ".pdf");

async function writeReports(d: Dual, xml: string): Promise<string[]> {
  const dir = entryDir(xml);
  await fs.mkdir(dir, { recursive: true });
  const out: string[] = [];
  for (const [r, name] of [[d.kosit, REPORT_KOSIT], [d.app, REPORT_APP]] as const) {
    const f = path.join(dir, name);
    if (r?.reportHtml) { await fs.writeFile(f, r.reportHtml, "utf8"); out.push(f); } else await fs.rm(f, { force: true });
  }
  return out;
}

async function writeOutputs(o: Outcome, d: Dual, source: string, xml: string) {
  const pdf = pdfFor(source, xml), data = path.join(entryDir(xml), DATA);
  await fs.mkdir(entryDir(xml), { recursive: true });
  await fs.writeFile(xml, o.xml, "utf8");
  await fs.writeFile(pdf, o.pdf);
  await fs.writeFile(data, JSON.stringify(o.invoice, null, 2), "utf8");
  return [xml, pdf, ...(await writeReports(d, xml)), data];
}

const state = (r: Result | null) => (r ? (r.accepted ? "gültig" : "ungültig") : "nicht geprüft") as Entry["kosit"];
/** records the result for the overview and rebuilds Uebersicht.html */
async function remember(source: string, xml: string, d: Dual, view: ViewData, inv?: Outcome["invoice"]) {
  const t = inv && totals(inv);
  await saveEntry({
    xml, source, updated: new Date().toISOString(), view,
    number: inv?.number || "", seller: inv?.seller.name || "", buyer: inv?.buyer.name || "", date: inv?.issue_date || "",
    payable: t ? t.payable.toFixed(2) : "", currency: inv?.currency || "",
    kosit: state(d.kosit), app: d.app.accepted ? "gültig" : "ungültig",
    errors: (d.kosit || d.app).messages.filter((m) => m.level === "error").length,
    missing: inv ? missingFields(view.checks?.at(-1)) : [],
    problems: (d.kosit || d.app).messages.filter((m) => m.level === "error").slice(0, 12)
      .map((m) => ({ code: m.code || m.source, text: m.text.replace(/\s+/g, " ").slice(0, 300) })),
  }).catch((e) => console.error("could not save the overview entry:", e.message));
  await writeBoardFile().catch((e) => console.error("could not write the overview:", e.message));
}
async function writeBoardFile() {
  const file = path.join(storeDir(), BOARD);
  await fs.mkdir(storeDir(), { recursive: true });
  await fs.writeFile(file, boardHtml(await entries(), new Date(), VERSION), "utf8");
  return file;
}
const rowOf = (e: Entry, root?: string): Row => ({
  file: root ? path.relative(root, e.source) : path.basename(e.source), xml: e.xml, number: e.number, seller: e.seller,
  kosit: e.kosit, app: e.app, agree: e.view.checks?.at(-1)?.agree === false ? "NEIN" : "ja", errors: String(e.errors || ""),
  payable: e.payable ? Number(e.payable).toFixed(2).replace(".", ",") : "", hint: "",
  missing: (e.missing || []).map((m) => `${m.label} (${m.bt})`).join(", "),
});

// Readers: auto = embedded XML, else the PDF text layer, else (scans, photos) Docling if available, else the page
// images go to Claude; text = text layer only; docling = Docling for any file; claude = page images to Claude.
type Reader = "auto" | "text" | "docling" | "claude";
const READER = z.enum(["auto", "text", "docling", "claude"]).optional().describe(
  "How to read the file. auto (default): embedded XML, else the PDF's text layer, else Docling for scans/photos (or you read the images if Docling is not available). " +
  "text: PDF text layer only. docling: Docling for any file (slower; use it when the text layer reads a PDF badly). claude: you read the page images yourself.");
class ClaudeReads extends Error {}

async function readOne(file: string, reader: Reader, waitMs: number): Promise<Outcome> {
  if (reader === "claude") throw new ClaudeReads();
  if (reader === "docling") {
    const r = await readWithDocling(file, { pdfjs: await (pdfjsP ??= loadPdfjs()), cacheDir: defaultCacheDir(), waitMs });
    return fromDocling(r.markdown, r.via, await validator());
  }
  const bytes = new Uint8Array(await fs.readFile(file));
  try {
    return await processFile(path.basename(file), bytes, reader === "text" ? "layout" : "auto", await validator(), await deps());
  } catch (e) {
    if (!(e instanceof ScanError)) throw e;
    if (!(await doclingAvailable())) throw new ClaudeReads();
    try { return await readOne(file, "docling", waitMs); } catch (d) {
      if (d instanceof DoclingPending) throw d;
      console.error(`Docling failed on ${file}: ${(d as Error).message}`);
      throw new ClaudeReads(`Docling could not read it (${(d as Error).message})`);
    }
  }
}

async function convertOne(file: string, reader: Reader = "auto", waitMs = 45_000) {
  const o = await readOne(file, reader, waitMs);
  const d = await official(o.xml, o.validation);
  const orig = o.original && o.originalXml ? await official(o.originalXml, o.original) : null;
  const xml = xmlFor(file);
  const files = await writeOutputs(o, d, file, xml);
  const view = invoiceView(path.basename(file), o, d, orig, xml, files);
  await remember(file, xml, d, view, o.invoice);
  return { o, d, orig, xml, files, view };
}

function report(o: Outcome, d: Dual, orig: Dual | null, files: string[], xml: string) {
  const t = totals(o.invoice);
  return [
    `Written:\n${files.map((f) => "- " + f).join("\n")}`,
    orig ? `UPLOADED XML AS RECEIVED\n${dualSummary(orig)}` : "",
    `GENERATED XRECHNUNG\n${dualSummary(d)}`,
    `Notes:\n${o.notes.map((n) => "- " + n).join("\n")}`,
    `Totals: net ${t.tax_exclusive.toFixed(2)}, VAT ${t.tax.toFixed(2)}, gross ${t.gross.toFixed(2)}, prepaid ${t.prepaid.toFixed(2)}, payable ${t.payable.toFixed(2)} ${o.invoice.currency}`,
    `Extracted invoice. To fix fields, pass them to build_xrechnung with file "${xml}": it overwrites that XML in place (no new files):\n` + JSON.stringify(o.invoice, null, 1),
  ].filter(Boolean).join("\n\n");
}

// ---------------------------------------------------------------- scans and photos
// No OCR here: the page images go back to Claude, who reads them and
// calls build_xrechnung with the fields. Images Claude can take directly: PNG/JPEG/WebP/GIF up to ~3.5 MB.
const IMAGE_MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
const isScan = (e: unknown) => e instanceof ScanError || e instanceof ClaudeReads;
async function scanImages(file: string): Promise<PageImage[]> {
  const ext = path.extname(file).toLowerCase(), bytes = await fs.readFile(file);
  if (IMAGE_MIME[ext]) {
    if (bytes.length > 3.5e6) throw new Error(`the image is ${(bytes.length / 1e6).toFixed(1)} MB; attach it to the chat instead (or save it smaller)`);
    return [{ mimeType: IMAGE_MIME[ext], data: bytes.toString("base64"), page: 1, width: 0, height: 0 }];
  }
  return scanPageImages(await (pdfjsP ??= loadPdfjs()), new Uint8Array(bytes));
}
async function scanResult(file: string, note = "") {
  let images: PageImage[] = [], why = "";
  try { images = await scanImages(file); } catch (e) { why = (e as Error).message; }
  const ask = `${file} is to be read by you${note ? ` (${note})` : ""}.\n` +
    (images.length ? `The ${images.length > 1 ? `first ${images.length} pages are` : "page is"} attached as image${images.length > 1 ? "s" : ""}. ` : `The page images could not be extracted (${why}). Ask the user to attach the file to the chat. `) +
    `Read the invoice fields from ${images.length ? "the image(s)" : "it"} (number, dates, seller and buyer with addresses, VAT IDs, e-mails, IBAN, every line with quantity, unit price and VAT rate, prepaid amounts), ` +
    `then call build_xrechnung with file "${file}". Do not invent values that are not on the document: ask the user for them.`;
  const view: ViewData = { kind: "scan", title: `${path.basename(file)}: Scan`,
    message: images.length ? "Claude liest die Rechnungsdaten aus dem Bild und erstellt daraus die XRechnung." + (note ? ` (${note})` : "")
      : `Die Seitenbilder ließen sich nicht entnehmen. Bitte die Datei in den Chat ziehen, damit Claude sie lesen kann (${why}).` };
  return {
    content: [{ type: "text" as const, text: ask }, ...images.map((i) => ({ type: "image" as const, data: i.data, mimeType: i.mimeType }))],
    structuredContent: view as unknown as Record<string, unknown>,
  };
}

function pendingResult(file: string, msg: string) {
  return withView(`${msg}\nDocling keeps reading in the background. Call convert_to_xrechnung again with the same path (and reader) in about 30 seconds to get the result; ` +
    "the first run also downloads the model once, which can take several minutes.",
    { kind: "scan", title: `${path.basename(file)}: Docling liest …`, message: `Docling liest das Dokument noch: ${msg.replace(/^Docling is still reading [^(]*/, "")}` });
}

// ---------------------------------------------------------------- tools
const server = new McpServer({ name: "xrechnung-validator", version: VERSION });

const VIEW_URI = "ui://xrechnung-validator/ergebnis.html";
const ui = { ui: { resourceUri: VIEW_URI } };
registerAppResource(server, "XRechnung Prüfergebnis", VIEW_URI, {
  description: "Both validators' verdicts, the findings, editable invoice fields, a PDF preview and the overview of all invoices",
}, async () => ({
  contents: [{ uri: VIEW_URI, mimeType: RESOURCE_MIME_TYPE, text: readFileSync(path.join(__dirname, "view.html"), "utf8"), _meta: { ui: { prefersBorder: true } } }],
}));

const OUTPUTS = "Writes the XRechnung next to the input as NAME.xml (NAME-xrechnung.xml for an XML input) and, for CSV/text/photo inputs, a " +
  "readable NAME.pdf with the XML attached. Reports and fields are kept in the extension's own folder and listed in the overview " +
  "(open_xrechnung_overview). Running it again overwrites the same files.";

registerAppTool(server, "convert_to_xrechnung", {
  title: "Convert an invoice to XRechnung",
  description: "Converts one invoice file to an XRechnung 3.0 UBL e-invoice and validates it twice: with the official KoSIT validator (Java) " +
    "and with the app's validator (same KoSIT XRechnung 3.0.2 rules). Accepts PDFs with a text layer or embedded ZUGFeRD/Factur-X/XRechnung XML, " +
    "UBL/CII or other XML, CSV, Markdown/text. " + OUTPUTS + " Shows the result in the chat. " +
    "Scans and photos (PNG, JPG, PDFs without text) are read with Docling when it is available (a locally installed docling command, else the built-in " +
    "Granite-Docling model); Docling runs in the background, so if the result says it is still reading, call this tool again later. Without Docling, " +
    "scans come back as images for you to read; then call build_xrechnung. For a whole folder use convert_folder_to_xrechnung.",
  inputSchema: {
    path: z.string().describe("Absolute path of the input file"),
    reader: READER,
  },
  _meta: ui,
}, async ({ path: p, reader }) => {
  const file = expand(p);
  try {
    if ((await fs.stat(file)).isDirectory()) return fail(`${file} is a folder: use convert_folder_to_xrechnung.`);
    const { o, d, orig, xml, files, view } = await convertOne(file, reader || "auto");
    const doclingText = o.engine === "docling"
      ? `\n\nDocling read this text (the fields above were extracted from it by heuristics, which often miss on scans). Compare them with ` +
        `the text, fix wrong or missing fields with build_xrechnung (file "${xml}"), and never add values that are not in it:\n` +
        o.sourceText.slice(0, 12000) + (o.sourceText.length > 12000 ? "\n…(truncated)" : "")
      : "";
    return withView(report(o, d, orig, files, xml) + doclingText, view);
  } catch (e) {
    const msg = (e as Error).message;
    if (e instanceof DoclingPending) return pendingResult(file, msg);
    return isScan(e) ? scanResult(file, e instanceof ClaudeReads ? msg : "it is a scan without a text layer")
      : fail(`Could not convert ${file}: ${msg}`);
  }
});

registerAppTool(server, "convert_folder_to_xrechnung", {
  title: "Convert a folder of invoices to XRechnung",
  description: "Converts every invoice file (PDF, XML, CSV, …) in a folder like convert_to_xrechnung: each gets its XRechnung next to it " +
    "(NAME.xml), validated by the official KoSIT validator (Java) and the app's validator. Shows a pass/fail table in the chat; the overview " +
    "lists them too. XRechnungen this extension wrote are skipped as inputs. Scans are read with Docling in the background when it is available: " +
    "run the tool again later to pick them up. Without Docling they are listed as not read: convert them one by one with convert_to_xrechnung.",
  inputSchema: {
    path: z.string().describe("Absolute path of the folder"),
    recursive: z.boolean().optional().describe("Also convert files in subfolders (default false)"),
  },
  _meta: ui,
}, async ({ path: p, recursive }) => {
  const root = expand(p);
  try {
    const known = await entries();
    const outputs = new Set(known.flatMap((e) => e.xml === e.source ? [] : [path.resolve(e.xml), ...(e.view.pdf ? [path.resolve(e.view.pdf)] : [])]));
    const files: string[] = [];
    const walk = async (dir: string) => {
      for (const e of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) {
          // output folders of versions before 0.9 hold a Rechnungsdaten.json
          const isOutput = await fs.stat(path.join(f, DATA)).then(() => true, () => false);
          if (recursive && !isOutput && !e.name.startsWith(".")) await walk(f);
        } else if (SUPPORTED.test(e.name) && !e.name.startsWith(".") && !/-xrechnung\.xml$/i.test(e.name) && !outputs.has(path.resolve(f))) files.push(f);
      }
    };
    await walk(root);
    if (!files.length) return fail(`No invoice files (PDF, XML, CSV, …) in ${root}.`);
    const rows: Row[] = [];
    let ok = 0;
    const deadline = Date.now() + 40_000; // how long scans may keep the call waiting for Docling in total
    for (const f of files) {
      const rel = path.relative(root, f);
      try {
        const { d, xml } = await convertOne(f, "auto", Math.max(0, deadline - Date.now()));
        if (d.kosit?.accepted) ok++;
        const errors = (d.kosit || d.app).messages.filter((m) => m.level === "error");
        const e = await entryFor(xml);
        rows.push({ ...(e ? rowOf(e, root) : { file: rel, xml, number: "", seller: "", kosit: state(d.kosit), app: "", agree: "", errors: "", payable: "" }),
          hint: errors.slice(0, 4).map((m) => m.code || m.source).join(", ") + (errors.length > 4 ? ", …" : "") || (d.kosit ? "" : d.kositError) });
      } catch (e) {
        const msg = (e as Error).message;
        rows.push({ file: rel, xml: "", number: "", seller: "", kosit: "nicht gelesen", app: "nicht gelesen", agree: "-", errors: "", payable: "",
          hint: e instanceof DoclingPending ? "Scan: Docling liest im Hintergrund, später erneut ausführen"
            : isScan(e) ? "Scan/Bild: einzeln mit convert_to_xrechnung umwandeln (Claude liest das Bild)" : msg.slice(0, 200) });
      }
    }
    const head = ["Datei", "XRechnung", "KoSIT (Java)", "App", "Fehler", "Zahlbetrag", "Hinweis"];
    const cells = (r: Row) => [r.file, r.xml ? path.relative(root, r.xml) : "", r.kosit, r.app + (r.agree === "NEIN" ? " (≠ KoSIT)" : ""), r.errors, r.payable, r.hint];
    const md = [`| ${head.join(" | ")} |`, `|${" --- |".repeat(head.length)}`, ...rows.map((r) => `| ${cells(r).map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`)];
    const title = `${ok} von ${files.length} Datei(en) gültig (KoSIT)`;
    const board = path.join(storeDir(), BOARD);
    return withView(`${ok} of ${files.length} file(s) are valid XRechnung according to the official KoSIT validator.\n\n${md.join("\n")}\n\nOverview of all invoices: ${board}`,
      { kind: "folder", title, rows, board });
  } catch (e) { return fail(`Could not convert the folder ${root}: ${(e as Error).message}`); }
});

registerAppTool(server, "validate_xrechnung", {
  title: "Validate an e-invoice XML",
  description: "Checks a UBL or CII invoice XML as-is with the official KoSIT validator (Java) and the app's validator (KoSIT XRechnung 3.0.2 rules). " +
    "Writes nothing next to the file: both reports are kept in the extension's own folder and listed in the overview. Shows the result in the chat.",
  inputSchema: { path: z.string().describe("Absolute path of the XML file") },
  _meta: ui,
}, async ({ path: p }) => {
  const file = expand(p);
  try {
    const xml = await fs.readFile(file, "utf8");
    const d = await official(xml, await (await validator()).validate(xml, path.basename(file)));
    const files = await writeReports(d, file);
    // an XRechnung this extension wrote: keep its source and fields, only the verdicts change
    const prev = await entryFor(file), mine = prev && prev.source !== file && prev.view.invoice;
    const view: ViewData = mine ? { ...prev.view, checks: [check("XRechnung", d)] }
      : { kind: "validation", title: path.basename(file), checks: [check("Prüfung", d)], files };
    await remember(mine ? prev.source : file, file, d, view, mine ? makeInvoice(prev.view.invoice as Parameters<typeof makeInvoice>[0]) : undefined);
    return withView(dualSummary(d) + (files.length ? `\n\nReports:\n${files.map((f) => "- " + f).join("\n")}` : ""), view);
  } catch (e) { return fail(`Could not validate ${file}: ${(e as Error).message}`); }
});

const partySchema = z.record(z.string(), z.string()).optional();
registerAppTool(server, "build_xrechnung", {
  title: "Build XRechnung from invoice fields",
  description: "Builds and validates an XRechnung from invoice fields, e.g. the JSON returned by convert_to_xrechnung with missing fields filled in " +
    "(buyer email = BT-49, Leitweg-ID = buyer_reference, seller vat_id, iban …), or the fields you read from a scan. Pass as file the XRechnung " +
    "XML from the earlier result (it is overwritten in place) or the original invoice (its XML goes next to it, as with convert_to_xrechnung). " +
    "Never creates copies or versions. Shows the result in the chat, where the user can also edit fields.",
  inputSchema: {
    invoice: z.object({
      seller: partySchema, buyer: partySchema,
      lines: z.array(z.record(z.string(), z.string())).optional(),
      allowances: z.array(z.record(z.string(), z.string())).optional(),
    }).catchall(z.string()).describe("Invoice fields (same shape as returned by convert_to_xrechnung)"),
    file: z.string().describe("The XRechnung XML to update in place, or the original invoice file (PDF, scan, CSV …)"),
  },
  _meta: ui,
}, async ({ invoice, file }) => {
  try {
    const { o, d, xml, files, view } = await buildAt(invoice, expand(file));
    return withView(report(o, d, null, files, xml), view);
  } catch (e) { return fail(`Could not build the XRechnung: ${(e as Error).message}`); }
});

/** builds from fields: an XRechnung we wrote (or one validated) is updated in place; an original invoice gets its XML next to it */
async function buildAt(invoice: Record<string, unknown>, file: string) {
  const known = await entryFor(file) || (isXml(file) ? await entryBySource(file) : null);
  const xml = known ? known.xml : isXml(file) ? file : xmlFor(file);
  const source = known ? known.source : file;
  const inv = makeInvoice(invoice as Parameters<typeof makeInvoice>[0]);
  const o = await build(inv, await validator());
  const d = await official(o.xml, o.validation);
  const files = await writeOutputs(o, d, source, xml);
  const view = invoiceView(path.basename(xml), o, d, null, xml, files);
  await remember(source, xml, d, view, o.invoice);
  return { o, d, xml, files, view };
}

// The live overview page (extension/live.ts): the fields typed there are merged into the stored fields and rebuilt.
const live = startLive(storeDir(), {
  page: async (token) => boardHtml(await entries(), new Date(), VERSION, token),
  save: async (xml, fields) => {
    const e = await entryFor(xml);
    if (!e) throw new Error("Diese Rechnung ist nicht in der Übersicht.");
    const inv = JSON.parse(await fs.readFile(path.join(entryDir(e.xml), DATA), "utf8")) as Record<string, unknown>;
    for (const [k, v] of Object.entries(fields)) {
      if (!FIELD_KEYS.has(k)) continue;
      const [a, b] = k.split(".");
      if (b) inv[a] = { ...(inv[a] as Record<string, unknown> | undefined), [b]: String(v).trim() };
      else inv[a] = String(v).trim();
    }
    const { d } = await buildAt(inv, e.xml);
    return { kosit: state(d.kosit), app: d.app.accepted ? "gültig" : "ungültig", errors: (d.kosit || d.app).messages.filter((m) => m.level === "error").length };
  },
});
live.catch((e) => console.error("live overview not started:", e.message));
const FIELD_KEYS = new Set(FIELDS.flatMap(([, fs]) => fs.map(([k]) => k)));

registerAppTool(server, "open_xrechnung_overview", {
  title: "Open the XRechnung overview",
  description: "Shows every invoice this extension has converted or validated, newest first, with both verdicts, errors and payable amounts, " +
    "in the chat (the user can open an invoice there to see and edit it). Also writes the same overview as a local page (Uebersicht.html); " +
    "with browser true it opens that page in the default browser (use that where the chat cannot show the view, e.g. Claude Code).",
  inputSchema: {
    browser: z.boolean().optional().describe("Also open the overview page in the default browser (default false)"),
    search: z.string().optional().describe("Only invoices whose file name, number, seller or buyer contains this text"),
  },
  _meta: ui,
}, async ({ browser, search }) => {
  try {
    const board = await writeBoardFile();
    const q = (search || "").toLowerCase();
    const list = (await entries()).filter((e) => !q || [e.source, e.xml, e.number, e.seller, e.buyer].join(" ").toLowerCase().includes(q));
    const url = await live.then((l) => l.url, () => "");
    if (browser) openInBrowser(url || board);
    const rows = list.map((e) => rowOf(e));
    const valid = list.filter((e) => e.kosit === "gültig").length;
    const lines = list.slice(0, 50).map((e) => `- ${e.source}: ${e.kosit} (KoSIT), app ${e.app}, ${e.errors} error(s)${e.payable ? `, ${e.payable} ${e.currency}` : ""}; XRechnung ${e.xml}` +
      (e.missing?.length ? `; missing: ${e.missing.map((m) => `${m.label} (${m.bt}, field ${m.key})`).join(", ")}` : ""));
    return withView(`${list.length} invoice(s), ${valid} valid according to KoSIT.${browser ? " Opened in the browser" : " Page"} (missing fields can be filled in there): ${url || board}\n${lines.join("\n")}`,
      { kind: "overview", title: "XRechnung-Übersicht", message: list.length ? `${list.length} Rechnung(en), ${valid} gültig laut KoSIT` : "Noch keine Rechnungen.", rows, board });
  } catch (e) { return fail(`Could not open the overview: ${(e as Error).message}`); }
});

function openInBrowser(file: string) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [file]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", file]] : ["xdg-open", [file]];
  try { spawn(cmd, args as string[], { detached: true, stdio: "ignore" }).on("error", (e) => console.error("open:", e.message)).unref(); }
  catch (e) { console.error("open:", (e as Error).message); }
}

// Only for the view (hidden from the model): one invoice from the overview, as the view last showed it.
registerAppTool(server, "show_xrechnung", {
  title: "Show an invoice from the overview",
  description: "Returns the stored result of one invoice for the result view.",
  inputSchema: { xml: z.string() },
  _meta: { ui: { resourceUri: VIEW_URI, visibility: ["app"] } },
}, async ({ xml }) => {
  const e = await entryFor(expand(xml));
  return e ? withView(`${e.xml}: ${e.kosit}`, e.view) : fail("Diese Rechnung ist nicht mehr in der Übersicht.");
});

// Only for the view's PDF preview (hidden from the model): the bytes of a PDF this extension wrote.
registerAppTool(server, "read_invoice_pdf", {
  title: "Read a generated invoice PDF",
  description: "Returns a generated invoice PDF (base64) for the preview in the result view.",
  inputSchema: { path: z.string() },
  _meta: { ui: { resourceUri: VIEW_URI, visibility: ["app"] } },
}, async ({ path: p }) => {
  const file = path.resolve(expand(p));
  try {
    const ours = file.toLowerCase().endsWith(".pdf") && (file.startsWith(path.resolve(storeDir()) + path.sep) ||
      (await entries()).some((e) => e.view.pdf && path.resolve(e.view.pdf) === file));
    if (!ours) return fail("Not a PDF written by this extension.");
    const bytes = await fs.readFile(file);
    if (bytes.length > 20e6) return fail("The PDF is too large for the preview.");
    return { content: [{ type: "text" as const, text: `${file} (${bytes.length} bytes)` }], structuredContent: { base64: bytes.toString("base64") } };
  } catch (e) { return fail((e as Error).message); }
});

// "xrechnung" prompt: one entry point for "convert and validate this file" (Claude Desktop lists it under the
// extension in the + menu; Claude Code shows it as /mcp__xrechnung-validator__xrechnung).
const XRECHNUNG_PROMPT = (file: string) =>
  `Turn ${file ? `the invoice(s) at ${file}` : "the invoice I give you (ask me for its absolute path if I haven't given one)"} into valid XRechnung 3.0.\n` +
  "1. A folder: call convert_folder_to_xrechnung and go through the files that are not valid. An XML e-invoice that should only be checked: validate_xrechnung. Otherwise: convert_to_xrechnung. Scans and photos are read with Docling (if it says it is still reading, call again in about 30 s); if images come back instead, read the fields from them yourself and call build_xrechnung.\n" +
  "2. Report both validators' verdicts: the official KoSIT validator (Java) is authoritative; say clearly if the app's validator disagrees or if KoSIT could not run.\n" +
  "3. For every error, name the field (BT number) and what is missing. Ask me only for values that are not in the document (e.g. buyer e-mail, Leitweg-ID, IBAN); never invent them.\n" +
  "4. When I give the missing values, call build_xrechnung with the corrected fields and the XRechnung XML as file (it is updated in place), and repeat until both validators accept. The XRechnung is saved next to the invoice as NAME.xml. The result view in the chat also lets me fill fields in myself; keep the text answer short since I can see the view.";
server.registerPrompt("xrechnung", {
  title: "XRechnung: convert and validate an invoice",
  description: "Convert an invoice (PDF, CSV, XML) to XRechnung 3.0 and validate it with the official KoSIT validator and the app's validator.",
  argsSchema: { file: z.string().optional().describe("Absolute path of the invoice file or folder") },
}, ({ file }) => ({ messages: [{ role: "user", content: { type: "text", text: XRECHNUNG_PROMPT(file || "") } }] }));
server.registerPrompt("uebersicht", {
  title: "XRechnung: overview of all invoices",
  description: "Show every converted or validated invoice with its verdicts, and open one to edit it.",
}, () => ({ messages: [{ role: "user", content: { type: "text", text: "Call open_xrechnung_overview and show me the overview of my XRechnungen. Keep your text answer to one line; I can see the view." } }] }));

server.connect(new StdioServerTransport()).catch((e) => { console.error(e); process.exit(1); });
