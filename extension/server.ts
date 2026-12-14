// Claude Desktop extension (MCP over stdio), built on the same TypeScript core as the browser app.
//   open_validator_ui     serves the browser app from this extension on 127.0.0.1 and opens it
//   convert_to_xrechnung  file (PDF with text layer / embedded XML, CSV, XML) -> XRechnung XML + PDF + KoSIT report
//   validate_xrechnung    checks an XML as-is with the KoSIT XRechnung configuration
//   build_xrechnung       invoice JSON (e.g. corrected fields) -> XRechnung XML + PDF + report
// Scans and photos need Granite-Docling on WebGPU, which only runs in the browser UI.
// Every validation runs twice: the official KoSIT validator (Java, run as a local daemon) and the app's own engine
// (SaxonJS + libxml2 on the same KoSIT configuration). Both verdicts are reported and any disagreement is flagged.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { invoice as makeInvoice, totals } from "../src/core/model";
import { build, processFile, validName, type Outcome } from "../src/core/pipeline";
import type { Result, Validator } from "../src/core/validator";
import { compareResults, parseKositReport, type Comparison } from "../src/core/kosit";
import { nodeDeps, nodeValidator } from "../src/node/engines";
import { KOSIT_VERSION, KositDaemon } from "../src/node/kosit-java";
import { kositHandler } from "../src/node/kosit-api";

declare const __VERSION__: string;
// stdout is the MCP channel: keep library logging (pdf.js warnings etc.) on stderr
console.log = console.info = console.warn = console.error;
const EXT = path.resolve(__dirname, "..");
const APP = path.join(EXT, "app");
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
  { saxon: require("saxon-js"), validateXML: require("xmllint-wasm").validateXML }, path.join(APP, "kosit")));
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
const fail = (t: string) => ({ ...text(t), isError: true });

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
const SUPPORTED = /\.(pdf|xml|csv|tsv|txt|md|png|jpe?g|webp)$/i;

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

async function convertOne(file: string, outRoot?: string) {
  const bytes = new Uint8Array(await fs.readFile(file));
  const o = await processFile(path.basename(file), bytes, "auto", await validator(), await deps());
  const d = await official(o.xml, o.validation);
  const orig = o.original && o.originalXml ? await official(o.originalXml, o.original) : null;
  const stem = stemOf(file);
  const dir = path.join(outRoot || path.dirname(file), stem);
  const files = await writeOutputs(o, d, dir, stem);
  return { o, d, orig, dir, files };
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

// ---------------------------------------------------------------- local UI server
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".wasm": "application/wasm", ".xml": "application/xml", ".xsd": "application/xml",
  ".sef": "application/json", ".txt": "text/plain; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
};
let uiUrl: Promise<string> | null = null;
function startUi(port: number): Promise<string> {
  return (uiUrl ??= new Promise((resolve, reject) => {
    const srv = http.createServer(async (req, res) => {
      if (req.url?.startsWith("/api/kosit")) { void kositApi(req, res); return; }
      try {
        const u = decodeURIComponent(new URL(req.url || "/", "http://x").pathname);
        const f = path.resolve(APP, "." + (u.endsWith("/") ? u + "index.html" : u));
        if (!f.startsWith(APP + path.sep)) { res.writeHead(403).end(); return; }
        const data = await fs.readFile(f);
        res.writeHead(200, { "Content-Type": MIME[path.extname(f)] || "application/octet-stream", "Cache-Control": "no-cache" }).end(data);
      } catch { res.writeHead(404).end("not found"); }
    });
    srv.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "EADDRINUSE" && port !== 0) { uiUrl = null; startUi(0).then(resolve, reject); } else reject(e);
    });
    srv.listen(port, "127.0.0.1", () => resolve(`http://127.0.0.1:${(srv.address() as { port: number }).port}/`));
  }));
}
const kositApi = kositHandler(kosit);

function openBrowser(url: string) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try { spawn(cmd, args as string[], { detached: true, stdio: "ignore" }).unref(); } catch { /* the URL is returned anyway */ }
}

// ---------------------------------------------------------------- tools
const server = new McpServer({ name: "xrechnung-validator", version: typeof __VERSION__ === "string" ? __VERSION__ : "dev" });

server.registerTool("open_validator_ui", {
  title: "Open the XRechnung validator UI",
  description: "Starts the XRechnung converter & validator web app locally (127.0.0.1, files never leave the computer) and opens it in the browser. " +
    "Use it for scans/photos (Granite-Docling runs there on WebGPU) or when the user wants to edit fields by hand.",
  inputSchema: { open: z.boolean().optional().describe("Open the default browser (default true)") },
}, async ({ open }) => {
  const url = await startUi(Number(process.env.XRECHNUNG_UI_PORT) || 8765);
  if (open !== false) openBrowser(url);
  return text(`The validator UI is running at ${url}`);
});

server.registerTool("convert_to_xrechnung", {
  title: "Convert an invoice to XRechnung",
  description: "Converts one invoice file to an XRechnung 3.0 UBL e-invoice and validates it twice: with the official KoSIT validator (Java) " +
    "and with the app's validator (same KoSIT XRechnung 3.0.2 rules). Accepts PDFs with a text layer or embedded ZUGFeRD/Factur-X/XRechnung XML, " +
    "UBL/CII or other XML, CSV, Markdown/text. Creates a folder named after the file next to it (or in out_dir) with NAME.xml, NAME.pdf " +
    "(readable PDF with the XML attached), Pruefbericht-KoSIT.html, Pruefbericht-App.html and Rechnungsdaten.json. For a whole folder use convert_folder_to_xrechnung.",
  inputSchema: {
    path: z.string().describe("Absolute path of the input file"),
    out_dir: z.string().optional().describe("Where to create the output folder (default: the input's folder)"),
  },
}, async ({ path: p, out_dir }) => {
  const file = expand(p);
  try {
    if ((await fs.stat(file)).isDirectory()) return fail(`${file} is a folder: use convert_folder_to_xrechnung.`);
    const { o, d, orig, files } = await convertOne(file, out_dir ? expand(out_dir) : undefined);
    return text(report(o, d, orig, files));
  } catch (e) {
    const msg = (e as Error).message;
    return fail(/Docling|WebGPU/.test(msg)
      ? `${msg}\nThis looks like a scan or image. Call open_validator_ui and drop the file there: Granite-Docling reads it in the browser on WebGPU.`
      : `Could not convert ${file}: ${msg}`);
  }
});

server.registerTool("convert_folder_to_xrechnung", {
  title: "Convert a folder of invoices to XRechnung",
  description: "Converts every invoice file (PDF, XML, CSV, …) in a folder like convert_to_xrechnung: one output folder per file next to it, " +
    "each validated by the official KoSIT validator (Java) and the app's validator. Writes Zusammenfassung.csv in the folder and returns a " +
    "pass/fail table. Existing output folders are not converted again.",
  inputSchema: {
    path: z.string().describe("Absolute path of the folder"),
    recursive: z.boolean().optional().describe("Also convert files in subfolders (default false)"),
  },
}, async ({ path: p, recursive }) => {
  const root = expand(p);
  try {
    const files: string[] = [];
    const walk = async (dir: string, depth: number) => {
      for (const e of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) {
          const isOutput = await fs.stat(path.join(f, DATA)).then(() => true, () => false);
          if (recursive && !isOutput && !e.name.startsWith(".")) await walk(f, depth + 1);
        } else if (SUPPORTED.test(e.name) && !e.name.startsWith(".") && e.name !== "Zusammenfassung.csv") files.push(f);
      }
    };
    await walk(root, 0);
    if (!files.length) return fail(`No invoice files (PDF, XML, CSV, …) in ${root}.`);
    const rows: string[][] = [];
    let ok = 0;
    for (const f of files) {
      const rel = path.relative(root, f);
      try {
        const { o, d, dir } = await convertOne(f);
        const k = d.kosit;
        const errors = (k || d.app).messages.filter((m) => m.level === "error");
        if (k?.accepted) ok++;
        rows.push([rel, path.relative(root, dir), k ? (k.accepted ? "gültig" : "ungültig") : "nicht geprüft",
          d.app.accepted ? "gültig" : "ungültig", d.comparison ? (d.comparison.agree ? "ja" : "NEIN") : "-",
          String(errors.length), totals(o.invoice).payable.toFixed(2).replace(".", ","),
          errors.slice(0, 4).map((m) => m.code || m.source).join(", ") + (errors.length > 4 ? ", …" : "") || (k ? "" : d.kositError)]);
      } catch (e) {
        const msg = (e as Error).message;
        rows.push([rel, "", "nicht gelesen", "nicht gelesen", "-", "", "", /Docling|WebGPU/.test(msg) ? "Scan/Bild: in open_validator_ui lesen (Docling)" : msg.slice(0, 200)]);
      }
    }
    const head = ["Datei", "Ausgabeordner", "KoSIT (Java)", "App", "Übereinstimmung", "Fehler", "Zahlbetrag", "Hinweis"];
    const csvCell = (c: string) => (/[;"\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
    const csv = path.join(root, "Zusammenfassung.csv");
    await fs.writeFile(csv, "\uFEFF" + [head, ...rows].map((r) => r.map(csvCell).join(";")).join("\r\n") + "\r\n", "utf8");
    const md = [`| ${head.join(" | ")} |`, `|${" --- |".repeat(head.length)}`, ...rows.map((r) => `| ${r.map((c) => c.replace(/\|/g, "\\|")).join(" | ")} |`)];
    return text(`${ok} of ${files.length} file(s) are valid XRechnung according to the official KoSIT validator.\n\n${md.join("\n")}\n\nSummary: ${csv}`);
  } catch (e) { return fail(`Could not convert the folder ${root}: ${(e as Error).message}`); }
});

server.registerTool("validate_xrechnung", {
  title: "Validate an e-invoice XML",
  description: "Checks a UBL or CII invoice XML as-is with the official KoSIT validator (Java) and the app's validator (KoSIT XRechnung 3.0.2 rules). " +
    "Writes Pruefbericht-KoSIT.html and Pruefbericht-App.html into a folder named after the file, next to it.",
  inputSchema: { path: z.string().describe("Absolute path of the XML file") },
}, async ({ path: p }) => {
  const file = expand(p);
  try {
    const xml = await fs.readFile(file, "utf8");
    const d = await official(xml, await (await validator()).validate(xml, path.basename(file)));
    const files = await writeReports(d, path.join(path.dirname(file), stemOf(file)));
    return text(dualSummary(d) + (files.length ? `\n\nReports:\n${files.map((f) => "- " + f).join("\n")}` : ""));
  } catch (e) { return fail(`Could not validate ${file}: ${(e as Error).message}`); }
});

const partySchema = z.record(z.string(), z.string()).optional();
server.registerTool("build_xrechnung", {
  title: "Build XRechnung from invoice fields",
  description: "Builds and validates an XRechnung from invoice fields, e.g. the JSON returned by convert_to_xrechnung with missing fields filled in " +
    "(buyer email = BT-49, Leitweg-ID = buyer_reference, seller vat_id, iban …). Writes NAME.xml, NAME.pdf, both reports and Rechnungsdaten.json into out_dir " +
    "(pass the invoice's output folder to update it in place).",
  inputSchema: {
    invoice: z.object({
      seller: partySchema, buyer: partySchema,
      lines: z.array(z.record(z.string(), z.string())).optional(),
      allowances: z.array(z.record(z.string(), z.string())).optional(),
    }).catchall(z.string()).describe("Invoice fields (same shape as returned by convert_to_xrechnung)"),
    out_dir: z.string().describe("Output folder, usually the one convert_to_xrechnung created"),
    name: z.string().optional().describe("File name stem (default: the output folder's name)"),
  },
}, async ({ invoice, out_dir, name }) => {
  try {
    const inv = makeInvoice(invoice as Parameters<typeof makeInvoice>[0]);
    const o = await build(inv, await validator());
    const d = await official(o.xml, o.validation);
    const dir = expand(out_dir);
    const files = await writeOutputs(o, d, dir, validName(name || path.basename(dir) || inv.number));
    return text(report(o, d, null, files));
  } catch (e) { return fail(`Could not build the XRechnung: ${(e as Error).message}`); }
});

// "xrechnung" prompt: one entry point for "convert and validate this file" (Claude Desktop lists it under the
// extension in the + menu; Claude Code shows it as /mcp__xrechnung-validator__xrechnung).
const XRECHNUNG_PROMPT = (file: string) =>
  `Turn ${file ? `the invoice(s) at ${file}` : "the invoice I give you (ask me for its absolute path if I haven't given one)"} into valid XRechnung 3.0.\n` +
  "1. A folder: call convert_folder_to_xrechnung and go through the files that are not valid. An XML e-invoice that should only be checked: validate_xrechnung. Otherwise: convert_to_xrechnung.\n" +
  "2. Report both validators' verdicts: the official KoSIT validator (Java) is authoritative; say clearly if the app's validator disagrees or if KoSIT could not run.\n" +
  "3. For every error, name the field (BT number) and what is missing. Ask me only for values that are not in the document (e.g. buyer e-mail, Leitweg-ID, IBAN); never invent them.\n" +
  "4. When I give the missing values, call build_xrechnung with the corrected fields and repeat until both validators accept, then list the output files.";
server.registerPrompt("xrechnung", {
  title: "XRechnung: convert and validate an invoice",
  description: "Convert an invoice (PDF, CSV, XML) to XRechnung 3.0 and validate it with the official KoSIT validator and the app's validator.",
  argsSchema: { file: z.string().optional().describe("Absolute path of the invoice file or folder") },
}, ({ file }) => ({ messages: [{ role: "user", content: { type: "text", text: XRECHNUNG_PROMPT(file || "") } }] }));

server.connect(new StdioServerTransport()).catch((e) => { console.error(e); process.exit(1); });
