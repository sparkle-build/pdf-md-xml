// Node engines for tests: the same module the Claude extension uses, with files from build/engine.
import path from "node:path";
import { createRequire } from "node:module";
import { Validator } from "../src/core/validator";
import { nodeDeps as deps, nodeValidator as validator } from "../src/node/engines";

const require = createRequire(import.meta.url);
let v: Promise<Validator> | null = null;
export function nodeValidator() {
  v ??= validator({ saxon: require("saxon-js"), validateXML: require("xmllint-wasm").validateXML }, path.resolve(__dirname, "../build/engine"));
  return v;
}
export async function nodeDeps() {
  return deps(await import("pdfjs-dist/legacy/build/pdf.mjs"));
}
export const samples = path.resolve(__dirname, "samples");
