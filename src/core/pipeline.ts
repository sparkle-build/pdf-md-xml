// file -> Invoice -> XRechnung UBL -> validation -> PDF. Engines (pdf.js, Docling, the validator) are injected,
// so the same code runs in the browser and in Node tests.
import { Invoice, totals } from "./model";
import { dec } from "./num";
import { Ingested, fromCsv, fromText, ingestXml } from "./ingest";
import { embeddedXml, readRows, type PdfDoc } from "./pdf";
import { fromLayout, hasTextLayer, layoutText } from "./pdflayout";
import { renderPdf } from "./render";
import { toUbl } from "./ubl";
import type { Result, Validator } from "./validator";
import { parseXml, text } from "./xml";

export type Engine = "auto" | "layout" | "docling";

export interface Deps {
  openPdf(bytes: Uint8Array): Promise<PdfDoc>;
  /** Page images or an image file -> Markdown (Granite-Docling on WebGPU in the browser). */
  docling?(input: { bytes: Uint8Array; name: string; pdf?: PdfDoc }, progress?: (msg: string) => void): Promise<string>;
  progress?(msg: string): void;
}

export interface Outcome {
  invoice: Invoice;
  xml: string;
  validation: Result;
  pdf: Uint8Array;
  notes: string[];
  original: Result | null;
  /** The uploaded (or PDF-embedded) UBL/CII XML, when there was one. */
  originalXml: string | null;
  engine: string;
  sourceText: string;
}

const ext = (name: string) => (/\.[^.]+$/.exec(name.toLowerCase())?.[0] || "");

export async function ingest(name: string, bytes: Uint8Array, engine: Engine, deps: Deps): Promise<Ingested> {
  const e = ext(name);
  const head = new TextDecoder().decode(bytes.slice(0, 64)).replace(/^﻿/, "").trimStart();
  if (e === ".xml" || head.startsWith("<?xml") || (head.startsWith("<") && e !== ".pdf" && e !== ".html")) {
    return ingestXml(new TextDecoder().decode(bytes), name);
  }
  if ([".csv", ".tsv", ".txt", ".md"].includes(e)) {
    const t = new TextDecoder().decode(bytes);
    const [inv, notes] = e === ".txt" || e === ".md" ? fromText(t) : fromCsv(t);
    return { invoice: inv, notes, originalXml: null, engine: e.slice(1), sourceText: e === ".md" || e === ".txt" ? t : "" };
  }
  if (e === ".pdf") {
    const doc = await deps.openPdf(bytes.slice());
    const att = await embeddedXml(doc);
    if (att) {
      const r = ingestXml(att.xml, att.name);
      r.notes = [`Used the e-invoice XML embedded in the PDF (${att.name}).`];
      return r;
    }
    if (engine !== "docling") {
      const rows = await readRows(doc);
      if (engine === "layout" || hasTextLayer(rows)) {
        const [inv, notes] = fromLayout(rows);
        return { invoice: inv, notes: [...notes, "Fields were read from the PDF's text layer: review them before exporting."],
          originalXml: null, engine: "layout", sourceText: layoutText(rows) };
      }
    }
    return viaDocling(name, bytes, deps, doc, engine === "auto" ? "The PDF has no text layer (scan): " : "");
  }
  if ([".png", ".jpg", ".jpeg", ".webp"].includes(e)) return viaDocling(name, bytes, deps);
  throw new Error(`Unsupported file type ${e || "(none)"}: use PDF, PNG/JPG, CSV or XML.`);
}

async function viaDocling(name: string, bytes: Uint8Array, deps: Deps, pdf?: PdfDoc, why = ""): Promise<Ingested> {
  if (!deps.docling) throw new Error(why + "reading it needs Docling (WebGPU), which is not available in this browser.");
  const md = await deps.docling({ bytes, name, pdf }, deps.progress);
  const [inv, notes] = fromText(md);
  return { invoice: inv, notes: [`${why}Extracted the text with Granite-Docling (WebGPU).`, ...notes], originalXml: null, engine: "docling", sourceText: md };
}

/** Safe gap-filling only (no invented business data). */
export function fillDefaults(inv: Invoice): string[] {
  const notes: string[] = [];
  for (const [role, p] of [["Seller", inv.seller], ["Buyer", inv.buyer]] as const) {
    if (!p.email && p.contact_email) {
      p.email = p.contact_email;
      notes.push(`${role} electronic address (BT-34/49) taken from the contact e-mail.`);
    }
  }
  if (!inv.buyer_reference && (inv.order_reference || inv.project_reference)) {
    inv.buyer_reference = inv.order_reference || inv.project_reference;
    notes.push(`No Leitweg-ID found: buyer reference (BT-10) set to the ${inv.order_reference ? "order" : "project"} number ` +
      `${inv.buyer_reference}. Replace it if the buyer gave you a Leitweg-ID or another reference.`);
  }
  if (inv.seller.email && !inv.seller.contact_email) {
    inv.seller.contact_email = inv.seller.email;
    notes.push("Seller contact e-mail (BT-43) taken from the seller's e-mail address.");
  }
  if (!inv.seller.contact_name && inv.seller.name && (inv.seller.phone || inv.seller.contact_email)) inv.seller.contact_name = inv.seller.name;
  return notes;
}

/** A file/folder name that is valid on Windows, macOS and Linux (umlauts and spaces are kept). */
export function validName(s: string, fallback = "Rechnung"): string {
  let n = (s || "").normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/\s+/g, " ").replace(/^[ .]+|[ .]+$/g, "").slice(0, 120);
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n)) n = "_" + n;
  return n || fallback;
}

export async function build(inv: Invoice, validator: Validator, notes: string[] = [], original: Result | null = null,
  meta: { engine?: string; sourceText?: string; originalXml?: string | null } = {}): Promise<Outcome> {
  notes = [...notes, ...fillDefaults(inv)];
  const xml = toUbl(inv);
  const validation = await validator.validate(xml, `${inv.number || "invoice"}.xml`);
  const pdf = await renderPdf(inv, xml, `${validName(inv.number)}.xml`);
  return { invoice: inv, xml, validation, pdf, notes, original, originalXml: meta.originalXml ?? null, engine: meta.engine || "", sourceText: meta.sourceText || "" };
}

export async function processFile(name: string, bytes: Uint8Array, engine: Engine, validator: Validator, deps: Deps): Promise<Outcome> {
  const ing = await ingest(name, bytes, engine, deps);
  const notes = [...ing.notes];
  let original: Result | null = null;
  if (ing.originalXml) {
    original = await validator.validate(ing.originalXml, name);
    const root = parseXml(ing.originalXml).documentElement;
    const stated = text(root, "(//*[local-name()='PayableAmount' or local-name()='DuePayableAmount'])[1]");
    const t = totals(ing.invoice);
    if (stated && !dec(stated).eq(t.payable))
      notes.push(`Payable amount in the upload is ${stated}, recomputed it is ${t.payable.toFixed(2)}: ` +
        "allowances, charges or prepayments may not have been carried over.");
    notes.push("Uploaded XML checked as received: " +
      (original.accepted ? "accepted." : `${original.messages.filter((m) => m.level === "error").length} error(s).`) +
      " The XRechnung UBL below is regenerated from its data.");
  }
  return build(ing.invoice, validator, notes, original, { engine: ing.engine, sourceText: ing.sourceText, originalXml: ing.originalXml });
}
