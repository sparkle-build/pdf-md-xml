// Node engines for tests (and later the Node .mcpb): SaxonJS Node build, xmllint-wasm, files from public/kosit.
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { Validator } from "../src/core/validator";

const require = createRequire(import.meta.url);
const kosit = path.resolve(__dirname, "../public/kosit");
let v: Promise<Validator> | null = null;
export function nodeValidator() {
  v ??= Validator.create({
    saxon: require("saxon-js"),
    validateXML: require("xmllint-wasm").validateXML,
    load: (p) => fs.readFile(path.join(kosit, p), "utf8"),
  });
  return v;
}

export async function nodeDeps() {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return {
    openPdf: (bytes: Uint8Array) =>
      pdfjs.getDocument({ data: bytes, disableFontFace: true, verbosity: 0 }).promise as never,
  };
}
export const samples = path.resolve(__dirname, "samples");
