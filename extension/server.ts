// Claude Desktop extension (MCP over stdio).
//   convert_to_xrechnung         file (PDF with text layer / embedded XML, CSV, XML) -> XRechnung XML + PDF + reports
//   convert_folder_to_xrechnung  the same for every invoice in a folder, plus Zusammenfassung.csv
//   validate_xrechnung           checks an XML as-is with the KoSIT XRechnung configuration
//   build_xrechnung              invoice JSON (e.g. corrected fields) -> XRechnung XML + PDF + reports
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
import { z } from "zod";
import { invoice as makeInvoice, totals } from "../src/core/model";
import { ScanError, build, fromDocling, processFile, validName, type Outcome } from "../src/core/pipeline";
import type { Result, Validator } from "../src/core/validator";
import { compareResults, parseKositReport, type Comparison } from "../src/core/kosit";
import { nodeDeps, nodeValidator } from "../src/node/engines";
import { KOSIT_VERSION, KositDaemon, defaultCacheDir } from "../src/node/kosit-java";
import { DoclingPending, doclingAvailable, readWithDocling } from "../src/node/docling";
import { scanPageImages, type PageImage } from "../src/node/page-images";
import type { Check, FolderRow, ViewData } from "./view/data";

declare const __VERSION__: string;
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
function invoiceView(title: string, o: Outcome, d: Dual, orig: Dual | null, dir: string, stem: string, files: string[]): ViewData {
  const t = totals(o.invoice), f = (x: { toFixed(n: number): string }) => x.toFixed(2);
  return {
    kind: "invoice", title, dir, stem, files, pdf: files.find((x) => x.endsWith(".pdf")),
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
// For an input "<dir>/<name>.<ext>" everything goes into the folder "<dir>/<name>/":
//   <name>.xml               the XRechnung (UBL)
//   <name>.pdf               readable invoice PDF with that XML attached
//   Pruefbericht-KoSIT.html  report of the official KoSIT validator (Java)
//   Pruefbericht-App.html    report of the app's validator
//   Rechnungsdaten.json      the extracted fields (input for build_xrechnung)
const REPORT_KOSIT = "Pruefbericht-KoSIT.html", REPORT_APP = "Pruefbericht-App.html", DATA = "Rechnungsdaten.json";
const SUPPORTED = /\.(pdf|xml|csv|tsv|txt|md|png|jpe?g|webp|gif)$/i;

const stemOf = (file: string) => validName(path.basename(file).replace(/\.[^.]+$/, ""));

async function writeReports(d: Dual, dir: string): Promise<string[]> {
  await fs.mkdir(dir, { recursive: true });
  const out: string[] = [];
  for (const [r, name] of [[d.kosit, REPORT_KOSIT], [d.app, REPORT_APP]] as const) {
    const f = path.join(dir, name);
    if (r?.reportHtml) { await fs.writeFile(f, r.reportHtml, "utf8"); out.push(f); } else await fs.rm(f, { force: true });
  }
  return out;
}

async function writeOutputs(o: Outcome, d: Dual, dir: string, stem: string) {
  await fs.mkdir(dir, { recursive: true });
  const xml = path.join(dir, `${stem}.xml`), pdf = path.join(dir, `${stem}.pdf`), data = path.join(dir, DATA);
  await fs.writeFile(xml, o.xml, "utf8");
  await fs.writeFile(pdf, o.pdf);
  await fs.writeFile(data, JSON.stringify(o.invoice, null, 2), "utf8");
  return [xml, pdf, ...(await writeReports(d, dir)), data];
}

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

async function convertOne(file: string, outRoot?: string, reader: Reader = "auto", waitMs = 45_000) {
  const o = await readOne(file, reader, waitMs);
  const d = await official(o.xml, o.validation);
  const orig = o.original && o.originalXml ? await official(o.originalXml, o.original) : null;
  const stem = stemOf(file);
  const dir = path.join(outRoot || path.dirname(file), stem);
  const files = await writeOutputs(o, d, dir, stem);
  return { o, d, orig, dir, stem, files };
}

function report(o: Outcome, d: Dual, orig: Dual | null, files: string[]) {
  const t = totals(o.invoice);
  return [
    `Written:\n${files.map((f) => "- " + f).join("\n")}`,
    orig ? `UPLOADED XML AS RECEIVED\n${dualSummary(orig)}` : "",
    `GENERATED XRECHNUNG\n${dualSummary(d)}`,
    `Notes:\n${o.notes.map((n) => "- " + n).join("\n")}`,
    `Totals: net ${t.tax_exclusive.toFixed(2)}, VAT ${t.tax.toFixed(2)}, gross ${t.gross.toFixed(2)}, prepaid ${t.prepaid.toFixed(2)}, payable ${t.payable.toFixed(2)} ${o.invoice.currency}`,
    "Extracted invoice (also in Rechnungsdaten.json; fix fields and pass it to build_xrechnung with the same out_dir to regenerate):\n" + JSON.stringify(o.invoice, null, 1),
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
async function scanResult(file: string, outRoot?: string, note = "") {
  const stem = stemOf(file), dir = path.join(outRoot || path.dirname(file), stem);
  let images: PageImage[] = [], why = "";
  try { images = await scanImages(file); } catch (e) { why = (e as Error).message; }
  const ask = `${file} is to be read by you${note ? ` (${note})` : ""}.\n` +
    (images.length ? `The ${images.length > 1 ? `first ${images.length} pages are` : "page is"} attached as image${images.length > 1 ? "s" : ""}. ` : `The page images could not be extracted (${why}). Ask the user to attach the file to the chat. `) +
    `Read the invoice fields from ${images.length ? "the image(s)" : "it"} (number, dates, seller and buyer with addresses, VAT IDs, e-mails, IBAN, every line with quantity, unit price and VAT rate, prepaid amounts), ` +
    `then call build_xrechnung with out_dir "${dir}" and name "${stem}". Do not invent values that are not on the document: ask the user for them.`;
  const view: ViewData = { kind: "scan", title: `${path.basename(file)}: Scan`, dir, stem,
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
const server = new McpServer({ name: "xrechnung-validator", version: typeof __VERSION__ === "string" ? __VERSION__ : "dev" });

const VIEW_URI = "ui://xrechnung-validator/ergebnis.html";
const ui = { ui: { resourceUri: VIEW_URI } };
registerAppResource(server, "XRechnung Prüfergebnis", VIEW_URI, {
  description: "Both validators' verdicts, the findings, editable invoice fields and a PDF preview",
}, async () => ({
  contents: [{ uri: VIEW_URI, mimeType: RESOURCE_MIME_TYPE, text: readFileSync(path.join(__dirname, "view.html"), "utf8"), _meta: { ui: { prefersBorder: true } } }],
}));

registerAppTool(server, "convert_to_xrechnung", {
  title: "Convert an invoice to XRechnung",
  description: "Converts one invoice file to an XRechnung 3.0 UBL e-invoice and validates it twice: with the official KoSIT validator (Java) " +
    "and with the app's validator (same KoSIT XRechnung 3.0.2 rules). Accepts PDFs with a text layer or embedded ZUGFeRD/Factur-X/XRechnung XML, " +
    "UBL/CII or other XML, CSV, Markdown/text. Creates a folder named after the file next to it (or in out_dir) with NAME.xml, NAME.pdf " +
    "(readable PDF with the XML attached), Pruefbericht-KoSIT.html, Pruefbericht-App.html and Rechnungsdaten.json, and shows the result in the chat. " +
    "Scans and photos (PNG, JPG, PDFs without text) are read with Docling when it is available (a locally installed docling command, else the built-in " +
    "Granite-Docling model); Docling runs in the background, so if the result says it is still reading, call this tool again later. Without Docling, " +
    "scans come back as images for you to read; then call build_xrechnung. For a whole folder use convert_folder_to_xrechnung.",
  inputSchema: {
    path: z.string().describe("Absolute path of the input file"),
    out_dir: z.string().optional().describe("Where to create the output folder (default: the input's folder)"),
    reader: READER,
  },
  _meta: ui,
}, async ({ path: p, out_dir, reader }) => {
  const file = expand(p), outRoot = out_dir ? expand(out_dir) : undefined;
  try {
    if ((await fs.stat(file)).isDirectory()) return fail(`${file} is a folder: use convert_folder_to_xrechnung.`);
    const { o, d, orig, dir, stem, files } = await convertOne(file, outRoot, reader || "auto");
    const doclingText = o.engine === "docling"
      ? `\n\nDocling read this text (the fields above were extracted from it by heuristics, which often miss on scans). Compare them with ` +
        `the text, fix wrong or missing fields with build_xrechnung (out_dir "${dir}"), and never add values that are not in it:\n` +
        o.sourceText.slice(0, 12000) + (o.sourceText.length > 12000 ? "\n…(truncated)" : "")
      : "";
    return withView(report(o, d, orig, files) + doclingText, invoiceView(path.basename(file), o, d, orig, dir, stem, files));
  } catch (e) {
    const msg = (e as Error).message;
    if (e instanceof DoclingPending) return pendingResult(file, msg);
    return isScan(e) ? scanResult(file, outRoot, e instanceof ClaudeReads ? msg : "it is a scan without a text layer")
      : fail(`Could not convert ${file}: ${msg}`);
  }
});

registerAppTool(server, "convert_folder_to_xrechnung", {
  title: "Convert a folder of invoices to XRechnung",
  description: "Converts every invoice file (PDF, XML, CSV, …) in a folder like convert_to_xrechnung: one output folder per file next to it, " +
    "each validated by the official KoSIT validator (Java) and the app's validator. Writes Zusammenfassung.csv in the folder and shows a " +
    "pass/fail table in the chat. Existing output folders are not converted again. Scans are read with Docling in the background when it is available: " +
    "run the tool again later to pick them up. Without Docling they are listed as not read: convert them one by one with convert_to_xrechnung.",
  inputSchema: {
    path: z.string().describe("Absolute path of the folder"),
    recursive: z.boolean().optional().describe("Also convert files in subfolders (default false)"),
  },
  _meta: ui,
}, async ({ path: p, recursive }) => {
  const root = expand(p);
  try {
    const files: string[] = [];
    const walk = async (dir: string) => {
      for (const e of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) {
          const isOutput = await fs.stat(path.join(f, DATA)).then(() => true, () => false);
          if (recursive && !isOutput && !e.name.startsWith(".")) await walk(f);
        } else if (SUPPORTED.test(e.name) && !e.name.startsWith(".") && e.name !== "Zusammenfassung.csv") files.push(f);
      }
    };
    await walk(root);
    if (!files.length) return fail(`No invoice files (PDF, XML, CSV, …) in ${root}.`);
    const rows: FolderRow[] = [];
    let ok = 0;
    const deadline = Date.now() + 40_000; // how long scans may keep the call waiting for Docling in total
    for (const f of files) {
      const rel = path.relative(root, f);
      try {
        const { o, d, dir } = await convertOne(f, undefined, "auto", Math.max(0, deadline - Date.now()));
        const k = d.kosit;
        const errors = (k || d.app).messages.filter((m) => m.level === "error");
        if (k?.accepted) ok++;
        rows.push({ file: rel, dir: path.relative(root, dir), kosit: k ? (k.accepted ? "gültig" : "ungültig") : "nicht geprüft",
          app: d.app.accepted ? "gültig" : "ungültig", agree: d.comparison ? (d.comparison.agree ? "ja" : "NEIN") : "-",
          errors: String(errors.length), payable: totals(o.invoice).payable.toFixed(2).replace(".", ","),
          hint: errors.slice(0, 4).map((m) => m.code || m.source).join(", ") + (errors.length > 4 ? ", …" : "") || (k ? "" : d.kositError) });
      } catch (e) {
        const msg = (e as Error).message;
        rows.push({ file: rel, dir: "", kosit: "nicht gelesen", app: "nicht gelesen", agree: "-", errors: "", payable: "",
          hint: e instanceof DoclingPending ? "Scan: Docling liest im Hintergrund, später erneut ausführen"
            : isScan(e) ? "Scan/Bild: einzeln mit convert_to_xrechnung umwandeln (Claude liest das Bild)" : msg.slice(0, 200) });
      }
    }
    const head = ["Datei", "Ausgabeordner", "KoSIT (Java)", "App", "Übereinstimmung", "Fehler", "Zahlbetrag", "Hinweis"];
    const cells = (r: FolderRow) => [r.file, r.dir, r.kosit, r.app, r.agree, r.errors, r.payable, r.hint];
    const csvCell = (c: string) => (/[;"\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
    const csv = path.join(root, "Zusammenfassung.csv");
    await fs.writeFile(csv, "﻿" + [head, ...rows.map(cells)].map((r) => r.map(csvCell).join(";")).join("\r\n") + "\r\n", "utf8");
    const md = [`| ${head.join(" | ")} |`, `|${" --- |".repeat(head.length)}`, ...rows.map((r) => `| ${cells(r).map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`)];
    const title = `${ok} von ${files.length} Datei(en) gültig (KoSIT)`;
    return withView(`${ok} of ${files.length} file(s) are valid XRechnung according to the official KoSIT validator.\n\n${md.join("\n")}\n\nSummary: ${csv}`,
      { kind: "folder", title, rows, csv });
  } catch (e) { return fail(`Could not convert the folder ${root}: ${(e as Error).message}`); }
});

registerAppTool(server, "validate_xrechnung", {
  title: "Validate an e-invoice XML",
  description: "Checks a UBL or CII invoice XML as-is with the official KoSIT validator (Java) and the app's validator (KoSIT XRechnung 3.0.2 rules). " +
    "Writes Pruefbericht-KoSIT.html and Pruefbericht-App.html into a folder named after the file, next to it, and shows the result in the chat.",
  inputSchema: { path: z.string().describe("Absolute path of the XML file") },
  _meta: ui,
}, async ({ path: p }) => {
  const file = expand(p);
  try {
    const xml = await fs.readFile(file, "utf8");
    const d = await official(xml, await (await validator()).validate(xml, path.basename(file)));
    const files = await writeReports(d, path.join(path.dirname(file), stemOf(file)));
    return withView(dualSummary(d) + (files.length ? `\n\nReports:\n${files.map((f) => "- " + f).join("\n")}` : ""),
      { kind: "validation", title: path.basename(file), checks: [check("Prüfung", d)], files });
  } catch (e) { return fail(`Could not validate ${file}: ${(e as Error).message}`); }
});

const partySchema = z.record(z.string(), z.string()).optional();
registerAppTool(server, "build_xrechnung", {
  title: "Build XRechnung from invoice fields",
  description: "Builds and validates an XRechnung from invoice fields, e.g. the JSON returned by convert_to_xrechnung with missing fields filled in " +
    "(buyer email = BT-49, Leitweg-ID = buyer_reference, seller vat_id, iban …), or the fields you read from a scan. Writes NAME.xml, NAME.pdf, both reports " +
    "and Rechnungsdaten.json into out_dir (pass the invoice's output folder to update it in place) and shows the result in the chat, where the user can also edit fields.",
  inputSchema: {
    invoice: z.object({
      seller: partySchema, buyer: partySchema,
      lines: z.array(z.record(z.string(), z.string())).optional(),
      allowances: z.array(z.record(z.string(), z.string())).optional(),
    }).catchall(z.string()).describe("Invoice fields (same shape as returned by convert_to_xrechnung)"),
    out_dir: z.string().describe("Output folder, usually the one convert_to_xrechnung created"),
    name: z.string().optional().describe("File name stem (default: the output folder's name)"),
  },
  _meta: ui,
}, async ({ invoice, out_dir, name }) => {
  try {
    const inv = makeInvoice(invoice as Parameters<typeof makeInvoice>[0]);
    const o = await build(inv, await validator());
    const d = await official(o.xml, o.validation);
    const dir = expand(out_dir), stem = validName(name || path.basename(dir) || inv.number);
    const files = await writeOutputs(o, d, dir, stem);
    return withView(report(o, d, null, files), invoiceView(`${stem}.xml`, o, d, null, dir, stem, files));
  } catch (e) { return fail(`Could not build the XRechnung: ${(e as Error).message}`); }
});

// Only for the view's PDF preview (hidden from the model): the bytes of a PDF this extension wrote.
registerAppTool(server, "read_invoice_pdf", {
  title: "Read a generated invoice PDF",
  description: "Returns a generated invoice PDF (base64) for the preview in the result view.",
  inputSchema: { path: z.string() },
  _meta: { ui: { resourceUri: VIEW_URI, visibility: ["app"] } },
}, async ({ path: p }) => {
  const file = expand(p);
  try {
    // only PDFs in an output folder of this extension (next to its Rechnungsdaten.json)
    if (!file.toLowerCase().endsWith(".pdf") || !(await fs.stat(path.join(path.dirname(file), DATA)).then(() => true, () => false)))
      return fail("Not a PDF written by this extension.");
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
  "4. When I give the missing values, call build_xrechnung with the corrected fields and repeat until both validators accept, then list the output files. The result view in the chat also lets me fill fields in myself; keep the text answer short since I can see the view.";
server.registerPrompt("xrechnung", {
  title: "XRechnung: convert and validate an invoice",
  description: "Convert an invoice (PDF, CSV, XML) to XRechnung 3.0 and validate it with the official KoSIT validator and the app's validator.",
  argsSchema: { file: z.string().optional().describe("Absolute path of the invoice file or folder") },
}, ({ file }) => ({ messages: [{ role: "user", content: { type: "text", text: XRECHNUNG_PROMPT(file || "") } }] }));

server.connect(new StdioServerTransport()).catch((e) => { console.error(e); process.exit(1); });
