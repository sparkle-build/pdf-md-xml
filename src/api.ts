// The app's "backend", running entirely in the browser: file -> invoice -> XRechnung UBL -> KoSIT validation -> PDF.
// Nothing is uploaded anywhere; the only network requests are this site's own files and, if Docling is used,
// the Granite-Docling model download from Hugging Face.
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { invoice as makeInvoice, totals, type Invoice as CoreInvoice } from "./core/model";
import { build, processFile, validName, type Deps, type Outcome } from "./core/pipeline";
import { counts, type Result as CoreResult } from "./core/validator";
import { compareResults, type Comparison } from "./core/kosit";
import type { PdfDoc } from "./core/pdf";
import { doclingMarkdown, webgpuStatus } from "./docling";
import { browserValidator } from "./engines";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface Party {
  name: string; street: string; city: string; postcode: string; country: string; vat_id: string;
  tax_number?: string; email: string; contact_name?: string; phone?: string; contact_email?: string;
}
export interface Line { name: string; quantity: string; unit: string; unit_price: string; vat_category: string; vat_rate: string; description?: string }
export interface Allowance { reason: string; amount: string; percent: string; base: string; vat_category: string; vat_rate: string; charge: string }
export interface Invoice {
  [key: string]: unknown;
  seller: Partial<Party>; buyer: Partial<Party>; lines: Partial<Line>[]; allowances?: Partial<Allowance>[];
}
export type Level = "error" | "warning" | "information";
export interface Message { source: string; level: Level; text: string; code: string; location: string }
export interface Validation {
  scenario: string | null; accepted: boolean; recommendation: string;
  counts: Record<Level, number>; messages: Message[];
}
export interface Artifacts { pdf: string; xml: string; report: string; originalReport?: string; xmlText: string; originalXmlText?: string; name: string }
export interface Result {
  invoice: Invoice; notes: string[];
  validation: Validation | null; original_validation?: Validation | null;
  engine?: string; source_text?: string; files?: Artifacts;
}
export type Engine = "auto" | "layout" | "docling";

const validation = (r: CoreResult): Validation => ({
  scenario: r.scenario, accepted: r.accepted, recommendation: r.recommendation, counts: counts(r), messages: r.messages,
});

let urls: string[] = [];
const blobUrl = (data: BlobPart, type: string) => {
  const u = URL.createObjectURL(new Blob([data], { type }));
  urls.push(u);
  return u;
};

let lastName = "";
function result(o: Outcome, name = lastName || validName(o.invoice.number)): Result {
  lastName = name;
  urls.forEach((u) => URL.revokeObjectURL(u));
  urls = [];
  return {
    invoice: o.invoice as unknown as Invoice,
    notes: o.notes,
    validation: validation(o.validation),
    original_validation: o.original ? validation(o.original) : null,
    engine: o.engine,
    source_text: o.sourceText,
    files: {
      name,
      pdf: blobUrl(o.pdf.slice(), "application/pdf"),
      xml: blobUrl(o.xml, "application/xml"),
      xmlText: o.xml,
      report: blobUrl(o.validation.reportHtml, "text/html"),
      originalReport: o.original ? blobUrl(o.original.reportHtml, "text/html") : undefined,
      originalXmlText: o.originalXml || undefined,
    },
  };
}

const deps = (progress: (m: string) => void): Deps => ({
  openPdf: (bytes) => pdfjs.getDocument({ data: bytes }).promise as unknown as Promise<PdfDoc>,
  docling: (input, p) => doclingMarkdown(input, p),
  progress,
});

export async function upload(file: File, engine: Engine, progress: (m: string) => void = () => {}): Promise<Result> {
  progress("Lade Prüfregeln …");
  const v = await browserValidator();
  progress(`Lese ${file.name} …`);
  const o = await processFile(file.name, new Uint8Array(await file.arrayBuffer()), engine, v, deps(progress));
  return result(o, validName(file.name.replace(/\.[^.]+$/, "")));
}

export async function rebuild(inv: Invoice): Promise<Result> {
  const v = await browserValidator();
  return result(await build(toCore(inv), v));
}

export const toCore = (inv: Invoice): CoreInvoice => makeInvoice(inv as Parameters<typeof makeInvoice>[0]);
export const totalsOf = (inv: Invoice) => totals(toCore(inv));

export async function engines() {
  const gpu = await webgpuStatus();
  return { docling: gpu.ok, reason: gpu.reason };
}

// ---------------------------------------------------------------- official KoSIT validator (Java)
// Java cannot run in a browser: the server that delivered this page (Claude extension, `npm run dev`/`preview`)
// runs the KoSIT validator locally and answers on api/kosit. On a plain static host it is unavailable.
export interface KositState { available: boolean; info?: string; error?: string; validation?: Validation; report?: string; comparison?: Comparison }
const NO_SERVER = "Der offizielle KoSIT-Validator (Java) läuft nicht im Browser. Er steht zur Verfügung, wenn die App über die " +
  "Claude-Erweiterung (open_validator_ui) oder mit npm run dev / npm run preview geöffnet wird.";

export async function kositCheck(xml: string, app: Validation): Promise<KositState> {
  let j: { available: boolean; info?: string; error?: string; result?: CoreResult };
  try {
    const r = await fetch("api/kosit", { method: "POST", headers: { "Content-Type": "application/xml" }, body: xml });
    if (!r.ok || !(r.headers.get("content-type") || "").includes("json")) return { available: false, error: NO_SERVER };
    j = await r.json();
  } catch { return { available: false, error: NO_SERVER }; }
  if (!j.available || !j.result) return { available: false, error: j.error || "unbekannter Fehler", info: j.info };
  const k = j.result;
  return {
    available: true, info: j.info, validation: validation(k),
    report: k.reportHtml ? blobUrl(k.reportHtml, "text/html") : undefined,
    comparison: compareResults(app as unknown as CoreResult, k),
  };
}
