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
import { build, processFile, safeName, type Outcome } from "../src/core/pipeline";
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

async function writeReports(d: Dual, base: string): Promise<string[]> {
  const out: string[] = [];
  if (d.kosit?.reportHtml) { await fs.writeFile(base + ".pruefbericht.html", d.kosit.reportHtml, "utf8"); out.push(base + ".pruefbericht.html"); }
  if (d.app.reportHtml) { await fs.writeFile(base + ".pruefbericht-app.html", d.app.reportHtml, "utf8"); out.push(base + ".pruefbericht-app.html"); }
  return out;
}

async function writeOutputs(o: Outcome, d: Dual, dir: string, stem: string) {
  await fs.mkdir(dir, { recursive: true });
  const xml = path.join(dir, `${stem}.xrechnung.xml`), pdf = path.join(dir, `${stem}.xrechnung.pdf`);
  await fs.writeFile(xml, o.xml, "utf8");
  await fs.writeFile(pdf, o.pdf);
  return [xml, pdf, ...(await writeReports(d, path.join(dir, stem)))];
}

function report(o: Outcome, d: Dual, orig: Dual | null, files: string[]) {
  const t = totals(o.invoice);
  return [
    `Written:\n${files.map((f) => "- " + f).join("\n")}`,
    orig ? `UPLOADED XML AS RECEIVED\n${dualSummary(orig)}` : "",
    `GENERATED XRECHNUNG\n${dualSummary(d)}`,
    `Notes:\n${o.notes.map((n) => "- " + n).join("\n")}`,
    `Totals: net ${t.tax_exclusive.toFixed(2)}, VAT ${t.tax.toFixed(2)}, gross ${t.gross.toFixed(2)}, prepaid ${t.prepaid.toFixed(2)}, payable ${t.payable.toFixed(2)} ${o.invoice.currency}`,
    "Extracted invoice (fix fields and pass it to build_xrechnung to regenerate):\n" + JSON.stringify(o.invoice, null, 1),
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
const server = new McpServer({ name: "pdf-md-xml", version: typeof __VERSION__ === "string" ? __VERSION__ : "dev" });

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
  description: "Converts an invoice file to an XRechnung 3.0 UBL e-invoice and validates it with the official KoSIT XRechnung 3.0.2 rules " +
    "(XSD + EN16931 + XRechnung Schematron). Accepts PDFs with a text layer or embedded ZUGFeRD/Factur-X/XRechnung XML, UBL/CII or other XML, CSV, Markdown/text. " +
    "Writes NAME.xrechnung.xml, NAME.xrechnung.pdf (readable PDF with the XML attached) and NAME.pruefbericht.html (KoSIT report) and returns the findings and the extracted fields.",
  inputSchema: {
    path: z.string().describe("Absolute path of the input file"),
    out_dir: z.string().optional().describe("Output folder (default: next to the input)"),
  },
}, async ({ path: p, out_dir }) => {
  const file = expand(p);
  try {
    const bytes = new Uint8Array(await fs.readFile(file));
    const o = await processFile(path.basename(file), bytes, "auto", await validator(), await deps());
    const d = await official(o.xml, o.validation);
    const orig = o.original && o.originalXml ? await official(o.originalXml, o.original) : null;
    const files = await writeOutputs(o, d, out_dir ? expand(out_dir) : path.dirname(file), path.basename(file).replace(/\.[^.]+$/, ""));
    return text(report(o, d, orig, files));
  } catch (e) {
    const msg = (e as Error).message;
    return fail(/Docling|WebGPU/.test(msg)
      ? `${msg}\nThis looks like a scan or image. Call open_validator_ui and drop the file there: Granite-Docling reads it in the browser on WebGPU.`
      : `Could not convert ${file}: ${msg}`);
  }
});

server.registerTool("validate_xrechnung", {
  title: "Validate an e-invoice XML",
  description: "Checks a UBL or CII invoice XML as-is with the KoSIT validator configuration for XRechnung 3.0.2 and writes the KoSIT report (NAME.pruefbericht.html).",
  inputSchema: { path: z.string().describe("Absolute path of the XML file") },
}, async ({ path: p }) => {
  const file = expand(p);
  try {
    const xml = await fs.readFile(file, "utf8");
    const d = await official(xml, await (await validator()).validate(xml, path.basename(file)));
    const files = await writeReports(d, file.replace(/\.[^.]+$/, ""));
    return text(dualSummary(d) + (files.length ? `\n\nReports:\n${files.map((f) => "- " + f).join("\n")}` : ""));
  } catch (e) { return fail(`Could not validate ${file}: ${(e as Error).message}`); }
});

const partySchema = z.record(z.string(), z.string()).optional();
server.registerTool("build_xrechnung", {
  title: "Build XRechnung from invoice fields",
  description: "Builds and validates an XRechnung from invoice fields, e.g. the JSON returned by convert_to_xrechnung with missing fields filled in " +
    "(buyer email = BT-49, Leitweg-ID = buyer_reference, seller vat_id, iban …). Writes XML, PDF and report.",
  inputSchema: {
    invoice: z.object({
      seller: partySchema, buyer: partySchema,
      lines: z.array(z.record(z.string(), z.string())).optional(),
      allowances: z.array(z.record(z.string(), z.string())).optional(),
    }).catchall(z.string()).describe("Invoice fields (same shape as returned by convert_to_xrechnung)"),
    out_dir: z.string().describe("Output folder"),
    name: z.string().optional().describe("File name stem (default: invoice number)"),
  },
}, async ({ invoice, out_dir, name }) => {
  try {
    const inv = makeInvoice(invoice as Parameters<typeof makeInvoice>[0]);
    const o = await build(inv, await validator());
    const d = await official(o.xml, o.validation);
    const files = await writeOutputs(o, d, expand(out_dir), safeName(name || inv.number || "invoice"));
    return text(report(o, d, null, files));
  } catch (e) { return fail(`Could not build the XRechnung: ${(e as Error).message}`); }
});

// "xrechnung" prompt: one entry point for "convert and validate this file" (Claude Desktop lists it under the
// extension in the + menu; Claude Code shows it as /mcp__pdf-md-xml__xrechnung).
const XRECHNUNG_PROMPT = (file: string) =>
  `Turn ${file ? `the invoice at ${file}` : "the invoice I give you (ask me for its absolute path if I haven't given one)"} into a valid XRechnung 3.0.\n` +
  "1. If it is an XML e-invoice that should only be checked, call validate_xrechnung. Otherwise call convert_to_xrechnung.\n" +
  "2. Report both validators' verdicts: the official KoSIT validator (Java) is authoritative; say clearly if the app's validator disagrees or if KoSIT could not run.\n" +
  "3. For every error, name the field (BT number) and what is missing. Ask me only for values that are not in the document (e.g. buyer e-mail, Leitweg-ID, IBAN); never invent them.\n" +
  "4. When I give the missing values, call build_xrechnung with the corrected fields and repeat until both validators accept, then list the output files.";
server.registerPrompt("xrechnung", {
  title: "XRechnung: convert and validate an invoice",
  description: "Convert an invoice (PDF, CSV, XML) to XRechnung 3.0 and validate it with the official KoSIT validator and the app's validator.",
  argsSchema: { file: z.string().optional().describe("Absolute path of the invoice file") },
}, ({ file }) => ({ messages: [{ role: "user", content: { type: "text", text: XRECHNUNG_PROMPT(file || "") } }] }));

server.connect(new StdioServerTransport()).catch((e) => { console.error(e); process.exit(1); });
