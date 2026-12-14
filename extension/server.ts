// Claude Desktop extension (MCP over stdio), built on the same TypeScript core as the browser app.
//   open_validator_ui     serves the browser app from this extension on 127.0.0.1 and opens it
//   convert_to_xrechnung  file (PDF with text layer / embedded XML, CSV, XML) -> XRechnung XML + PDF + KoSIT report
//   validate_xrechnung    checks an XML as-is with the KoSIT XRechnung configuration
//   build_xrechnung       invoice JSON (e.g. corrected fields) -> XRechnung XML + PDF + report
// Scans and photos need Granite-Docling on WebGPU, which only runs in the browser UI.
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
import { nodeDeps, nodeValidator } from "../src/node/engines";

declare const __VERSION__: string;
// stdout is the MCP channel: keep library logging (pdf.js warnings etc.) on stderr
console.log = console.info = console.warn = console.error;
const APP = path.resolve(__dirname, "..", "app");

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

function summary(r: Result) {
  const errs = r.messages.filter((m) => m.level === "error"), warns = r.messages.filter((m) => m.level === "warning");
  const line = (m: Result["messages"][number]) => `- [${m.level}] ${m.code || m.source}: ${m.text.replace(/\s+/g, " ").slice(0, 300)}`;
  return [
    `Verdict: ${r.accepted ? "ACCEPTED" : "REJECTED"} (${r.scenario || "no matching scenario"})`,
    r.recommendation, `${errs.length} error(s), ${warns.length} warning(s).`,
    ...errs.map(line), ...warns.map(line),
  ].filter(Boolean).join("\n");
}

async function writeOutputs(o: Outcome, dir: string, stem: string) {
  await fs.mkdir(dir, { recursive: true });
  const files = {
    xml: path.join(dir, `${stem}.xrechnung.xml`),
    pdf: path.join(dir, `${stem}.xrechnung.pdf`),
    report: path.join(dir, `${stem}.pruefbericht.html`),
  };
  await fs.writeFile(files.xml, o.xml, "utf8");
  await fs.writeFile(files.pdf, o.pdf);
  await fs.writeFile(files.report, o.validation.reportHtml, "utf8");
  return files;
}

function report(o: Outcome, files: Record<string, string>) {
  const t = totals(o.invoice);
  return [
    `Written:\n- ${files.xml}\n- ${files.pdf}\n- ${files.report}`,
    o.original ? `Uploaded XML as received:\n${summary(o.original)}` : "",
    `Generated XRechnung:\n${summary(o.validation)}`,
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
    const files = await writeOutputs(o, out_dir ? expand(out_dir) : path.dirname(file), path.basename(file).replace(/\.[^.]+$/, ""));
    return text(report(o, files));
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
    const r = await (await validator()).validate(await fs.readFile(file, "utf8"), path.basename(file));
    const out = file.replace(/\.[^.]+$/, "") + ".pruefbericht.html";
    if (r.reportHtml) await fs.writeFile(out, r.reportHtml, "utf8");
    return text(summary(r) + (r.reportHtml ? `\n\nReport: ${out}` : ""));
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
    const files = await writeOutputs(o, expand(out_dir), safeName(name || inv.number || "invoice"));
    return text(report(o, files));
  } catch (e) { return fail(`Could not build the XRechnung: ${(e as Error).message}`); }
});

server.connect(new StdioServerTransport()).catch((e) => { console.error(e); process.exit(1); });
