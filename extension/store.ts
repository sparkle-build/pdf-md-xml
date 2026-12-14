// The extension's own folder: one subfolder per invoice with its reports, fields and the latest result, plus the
// overview page. Next to the user's invoice only the XRechnung XML is written (and a readable PDF when the input was
// not a PDF or XML), so editing an invoice through the chat never adds files there: everything is overwritten in place.
//   <store>/Uebersicht.html                     overview of every invoice (rebuilt after each run)
//   <store>/Rechnungen/<name>-<hash>/
//     Eintrag.json                              source, XML path, last result (for the overview and the chat view)
//     Rechnungsdaten.json                       the extracted fields (input for build_xrechnung)
//     Pruefbericht-KoSIT.html, Pruefbericht-App.html
//     <name>.pdf                                readable PDF with the XML attached (PDF and XML inputs)
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ViewData } from "./view/data";

export const storeDir = () =>
  process.env.XRECHNUNG_STORE ||
  (process.platform === "win32" ? path.join(process.env.APPDATA || os.homedir(), "xrechnung-validator")
    : process.platform === "darwin" ? path.join(os.homedir(), "Library", "Application Support", "xrechnung-validator")
      : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "xrechnung-validator"));

export const ENTRY = "Eintrag.json", DATA = "Rechnungsdaten.json";
export const REPORT_KOSIT = "Pruefbericht-KoSIT.html", REPORT_APP = "Pruefbericht-App.html";
export const BOARD = "Uebersicht.html";

export interface Entry {
  /** the XRechnung XML next to the invoice (the key of the entry) */
  xml: string;
  /** the file it came from (equals xml for validate_xrechnung) */
  source: string;
  updated: string;
  number: string; seller: string; buyer: string; date: string; payable: string; currency: string;
  kosit: "gültig" | "ungültig" | "nicht geprüft";
  app: "gültig" | "ungültig";
  errors: number;
  /** fields the errors point at (key as in Rechnungsdaten.json, e.g. buyer.email) */
  missing?: { key: string; label: string; bt: string }[];
  /** the errors of the authoritative validator (KoSIT, else the app), shortened */
  problems?: { code: string; text: string }[];
  /** what the chat view showed last */
  view: ViewData;
}

const slug = (s: string) => s.replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "Rechnung";
export const entryDir = (xml: string) => path.join(storeDir(), "Rechnungen",
  `${slug(path.basename(xml, path.extname(xml)))}-${createHash("sha256").update(path.resolve(xml)).digest("hex").slice(0, 8)}`);

export async function saveEntry(e: Entry) {
  const dir = entryDir(e.xml);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, ENTRY), JSON.stringify(e, null, 1), "utf8");
}

export async function entries(): Promise<Entry[]> {
  const root = path.join(storeDir(), "Rechnungen");
  const dirs = await fs.readdir(root).catch(() => [] as string[]);
  const out: Entry[] = [];
  for (const d of dirs) {
    try { out.push(JSON.parse(await fs.readFile(path.join(root, d, ENTRY), "utf8"))); } catch { /* not an entry */ }
  }
  return out.sort((a, b) => b.updated.localeCompare(a.updated));
}

export async function entryFor(xml: string): Promise<Entry | null> {
  try { return JSON.parse(await fs.readFile(path.join(entryDir(xml), ENTRY), "utf8")); } catch { return null; }
}

/** The entry whose source is this file (to find the XML that a convert run made from it). */
export async function entryBySource(source: string): Promise<Entry | null> {
  const s = path.resolve(source);
  return (await entries()).find((e) => path.resolve(e.source) === s && path.resolve(e.xml) !== s) || null;
}
