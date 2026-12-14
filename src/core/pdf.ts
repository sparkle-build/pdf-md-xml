// pdf.js glue shared by the browser app and the Node tests: words with positions, embedded XML attachments.
import { Row, buildRows, splitItem, type PageWord } from "./pdflayout";
import { kind } from "./readers";
import { parseXml } from "./xml";

/** The subset of pdf.js's PDFDocumentProxy used here (pdfjs-dist in the browser, its legacy build in Node). */
export interface PdfDoc {
  numPages: number;
  getPage(n: number): Promise<{
    view: number[];
    getTextContent(): Promise<{ items: unknown[] }>;
  }>;
  getAttachments(): Promise<Map<string, Att> | Record<string, Att> | null>;
  /** pdf.js 6 loads attachment bytes lazily. */
  getAttachmentContent?(id: string): Promise<Uint8Array | null>;
}
interface Att { filename?: string; content?: Uint8Array | null }
interface TextItem { str: string; transform: number[]; width: number; height: number }

export async function readRows(doc: PdfDoc, maxPages = 50): Promise<Row[]> {
  const pages: { width: number; words: PageWord[] }[] = [];
  for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) {
    const page = await doc.getPage(n);
    const [x0, , x1, y1] = page.view;
    const words: PageWord[] = [];
    for (const it of (await page.getTextContent()).items as TextItem[]) {
      if (!it.str || !it.str.trim() || !it.transform) continue;
      const [a, b, c, , e, f] = it.transform;
      if (Math.abs(b) > 0.01 || Math.abs(c) > 0.01 || a <= 0) continue; // rotated text: not part of the invoice layout
      // rows are grouped by baseline (minus a nominal cap height), so mixed font sizes on one line stay together
      words.push(...splitItem(it.str, e - x0, y1 - f - 8, it.width));
    }
    pages.push({ width: x1 - x0, words });
  }
  return buildRows(pages);
}

/** ZUGFeRD / Factur-X / XRechnung-in-PDF attachments (and PDFs this app made). */
export async function embeddedXml(doc: PdfDoc): Promise<{ name: string; xml: string } | null> {
  let atts: Awaited<ReturnType<PdfDoc["getAttachments"]>> = null;
  try { atts = await doc.getAttachments(); } catch { return null; }
  const entries = atts instanceof Map ? [...atts.entries()] : Object.entries(atts || {});
  for (const [key, att] of entries) {
    const name = att.filename || key;
    if (!name.toLowerCase().endsWith(".xml")) continue;
    const bytes = att.content || (doc.getAttachmentContent ? await doc.getAttachmentContent(key).catch(() => null) : null);
    if (!bytes) continue;
    const xml = new TextDecoder("utf-8").decode(bytes);
    try {
      if (kind(parseXml(xml).documentElement as unknown as Element)) return { name, xml };
    } catch { /* not well-formed: ignore */ }
  }
  return null;
}
