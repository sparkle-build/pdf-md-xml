// Node engines for the shared core (Claude Desktop extension and tests): SaxonJS's Node build, xmllint-wasm,
// pdf.js's legacy build, KoSIT files read from a directory (build/engine, shipped as engine/ in the extension).
import fs from "node:fs/promises";
import path from "node:path";
import { Validator, type Engines } from "../core/validator";
import type { Deps } from "../core/pipeline";
import type { PdfDoc } from "../core/pdf";

export function nodeValidator(mods: { saxon: unknown; validateXML: unknown }, kositDir: string): Promise<Validator> {
  return Validator.create({
    saxon: mods.saxon as Engines["saxon"],
    validateXML: mods.validateXML as Engines["validateXML"],
    load: (p) => fs.readFile(path.join(kositDir, p), "utf8"),
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function nodeDeps(pdfjs: any): Deps {
  return {
    openPdf: (bytes) => pdfjs.getDocument({ data: bytes, disableFontFace: true, isOffscreenCanvasSupported: false, useWorkerFetch: false, verbosity: 0 }).promise as Promise<PdfDoc>,
  };
}
