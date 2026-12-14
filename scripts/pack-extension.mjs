// Packs the Claude Desktop extension (.mcpb): MCP server bundled with esbuild, its in-chat result view (MCP App,
// one self-contained HTML file), the KoSIT data prepared by `npm run kosit` and the three runtime packages that are
// shipped unmodified (SaxonJS, xmllint-wasm, pdf.js). `npm run pack:extension` runs `npm run kosit` first.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const stage = path.join(root, "build", "extension");
// extension id: lowercase kebab-case; the display name has no "&" (Claude derives tool prefixes from it)
const EXT_NAME = "xrechnung-validator";
const outFile = path.join(root, "build", `${EXT_NAME}-${pkg.version}.mcpb`);
const engineSrc = path.join(root, "build", "engine");
if (!fs.existsSync(path.join(engineSrc, "manifest.json"))) throw new Error("build/engine is missing: run npm run kosit first");

fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, "server"), { recursive: true });

const runtime = ["saxon-js", "xmllint-wasm", "pdfjs-dist", "@huggingface/transformers"];
await build({
  entryPoints: [path.join(root, "extension", "server.ts")],
  outfile: path.join(stage, "server", "index.cjs"),
  bundle: true, platform: "node", format: "cjs", target: "node22",
  external: [...runtime, "onnxruntime-node"], define: { __VERSION__: JSON.stringify(pkg.version) }, logLevel: "warning",
});
fs.cpSync(engineSrc, path.join(stage, "engine"), { recursive: true });

// the in-chat view: view.ts (with the MCP Apps client and pdf.js) bundled and inlined into view.html, because the
// host's sandboxed frame loads no scripts from elsewhere
const view = await build({
  entryPoints: [path.join(root, "extension", "view", "view.ts")],
  bundle: true, write: false, platform: "browser", format: "iife", target: "chrome120", minify: true,
  define: { __VERSION__: JSON.stringify(pkg.version) }, logLevel: "warning", legalComments: "none",
});
const viewJs = view.outputFiles[0].text.replace(/<\/(script)/gi, "<\\/$1");
const viewHtml = fs.readFileSync(path.join(root, "extension", "view", "view.html"), "utf8");
if (!viewHtml.includes("/*VIEW_SCRIPT*/")) throw new Error("view.html: script placeholder missing");
fs.writeFileSync(path.join(stage, "server", "view.html"), viewHtml.replace("/*VIEW_SCRIPT*/", () => viewJs));

// the official KoSIT validator (Apache-2.0) and the unmodified XRechnung configuration it runs
const KOSIT = "1.6.3", JAR = `validator-${KOSIT}-standalone.jar`;
const JAR_SHA256 = "799e64befca97d4080e03608c80b85dd5a5ecc5f4ae4f35d1116ec2855b9a7c9";
const cachedJar = path.join(root, "build", "cache", JAR);
if (!fs.existsSync(cachedJar)) {
  const r = await fetch(`https://repo1.maven.org/maven2/org/kosit/validator/${KOSIT}/${JAR}`);
  if (!r.ok) throw new Error(`KoSIT jar download: HTTP ${r.status}`);
  fs.mkdirSync(path.dirname(cachedJar), { recursive: true });
  fs.writeFileSync(cachedJar, Buffer.from(await r.arrayBuffer()));
}
const { createHash } = await import("node:crypto");
if (createHash("sha256").update(fs.readFileSync(cachedJar)).digest("hex") !== JAR_SHA256) throw new Error("KoSIT jar checksum mismatch");
fs.mkdirSync(path.join(stage, "kosit"), { recursive: true });
fs.copyFileSync(cachedJar, path.join(stage, "kosit", JAR));
fs.cpSync(path.join(root, "kosit", "config"), path.join(stage, "kosit-config"), { recursive: true });

const deps = Object.fromEntries(runtime.map((n) => [n, JSON.parse(fs.readFileSync(path.join(root, "node_modules", n, "package.json"), "utf8")).version]));
fs.writeFileSync(path.join(stage, "server", "package.json"), JSON.stringify({ name: `${EXT_NAME}-server`, private: true, dependencies: deps }, null, 1));
execFileSync("npm", ["install", "--omit=dev", "--omit=optional", "--ignore-scripts", "--no-package-lock", "--no-audit", "--no-fund"],
  { cwd: path.join(stage, "server"), stdio: "inherit" });
// Docling (Granite-Docling on transformers.js): onnxruntime-node for macOS arm64 and Windows x64 only; sharp (image
// resizing in the processor) as its WebAssembly build, which runs everywhere; no onnxruntime-web (bundled in dist).
const nm = path.join(stage, "server", "node_modules");
const sharpVersion = JSON.parse(fs.readFileSync(path.join(nm, "sharp", "package.json"), "utf8")).version;
execFileSync("npm", ["install", "--no-save", "--force", "--ignore-scripts", "--no-package-lock", "--no-audit", "--no-fund", `@img/sharp-wasm32@${sharpVersion}`],
  { cwd: path.join(stage, "server"), stdio: "inherit" });
fs.rmSync(path.join(nm, "onnxruntime-web"), { recursive: true, force: true });
const ortBin = path.join(nm, "onnxruntime-node", "bin", "napi-v6");
for (const os of fs.readdirSync(ortBin)) for (const arch of fs.readdirSync(path.join(ortBin, os)))
  if (!["darwin/arm64", "win32/x64"].includes(`${os}/${arch}`)) fs.rmSync(path.join(ortBin, os, arch), { recursive: true, force: true });
for (const d of fs.readdirSync(path.join(nm, "@img"))) if (!["sharp-wasm32", "colour"].includes(d)) fs.rmSync(path.join(nm, "@img", d), { recursive: true, force: true });
const tfDist = path.join(nm, "@huggingface", "transformers", "dist");
for (const f of fs.readdirSync(tfDist)) if (f !== "transformers.node.cjs") fs.rmSync(path.join(tfDist, f), { recursive: true, force: true });
fs.rmSync(path.join(nm, "@huggingface", "transformers", "types"), { recursive: true, force: true });

// pdf.js: only the legacy Node build (and CMaps for CID fonts) is used
const pdfjs = path.join(stage, "server", "node_modules", "pdfjs-dist");
for (const d of ["build", "web", "image_decoders", "types", "standard_fonts", "wasm", "iccs"]) fs.rmSync(path.join(pdfjs, d), { recursive: true, force: true });
for (const f of fs.readdirSync(path.join(pdfjs, "legacy"), { recursive: true }))
  if (/\.(map|d\.mts|d\.ts)$|sandbox|viewer|image_decoders/.test(f)) fs.rmSync(path.join(pdfjs, "legacy", f), { recursive: true, force: true });

const manifest = {
  manifest_version: "0.3",
  name: EXT_NAME,
  display_name: "XRechnung Validator",
  version: pkg.version,
  description: "Convert invoices (PDF, CSV, XML) to XRechnung 3.0 and validate them with the official KoSIT validator, locally.",
  long_description: "Converts PDF invoices (text layer or embedded ZUGFeRD/Factur-X XML), CSV and any XML into XRechnung 3.0 UBL, " +
    "validates them twice, with the official KoSIT validator (Java, run locally; Java 11+ is used if installed, otherwise a Temurin JRE " +
    "is downloaded once) and with the app's own engine on the same KoSIT XRechnung 3.0.2 configuration, flagging any disagreement, and saves the XRechnung next to the invoice (Rechnung.pdf -> Rechnung.xml; edits overwrite it in place). " +
    "Results appear inside the chat (both verdicts, findings, editable fields, PDF preview), and an overview lists every invoice, in the chat or in the browser. " +
    "Scans and photos are read with Docling: a locally installed docling command, or the built-in Granite-Docling model (macOS on Apple silicon, " +
    "Windows x64; downloaded once from Hugging Face), otherwise Claude reads the page images. Validation and conversion run on this computer.",
  author: { name: "sparkle-build" },
  repository: { type: "git", url: "https://github.com/sparkle-build/pdf-md-xml" },
  license: "MIT; bundled: Apache-2.0 (KoSIT validator and configuration), SaxonJS under the Saxonica licence (server/node_modules/saxon-js/LICENSE.txt)",
  keywords: ["xrechnung", "e-invoice", "kosit", "ubl", "zugferd", "validator"],
  server: {
    type: "node",
    entry_point: "server/index.cjs",
    mcp_config: { command: "node", args: ["${__dirname}/server/index.cjs"], env: {} },
  },
  tools: [
    { name: "convert_to_xrechnung", description: "Convert one PDF/CSV/XML invoice to XRechnung and validate it; the XML is saved next to the file" },
    { name: "convert_folder_to_xrechnung", description: "Convert every invoice in a folder (each XML next to its file) and show a pass/fail table" },
    { name: "validate_xrechnung", description: "Validate a UBL/CII invoice XML with the official KoSIT validator and the app's engine" },
    { name: "build_xrechnung", description: "Build and validate an XRechnung from (corrected) invoice fields; updates the XML in place" },
    { name: "open_xrechnung_overview", description: "Overview of every invoice handled so far, in the chat or in the browser" },
    { name: "show_xrechnung", description: "One invoice from the overview (used by the view, not by Claude)" },
    { name: "read_invoice_pdf", description: "PDF preview for the result view (used by the view, not by Claude)" },
  ],
  prompts: [{
    name: "xrechnung",
    description: "Convert an invoice (PDF, CSV, XML) to XRechnung 3.0 and validate it with the official KoSIT validator and the app's validator",
    arguments: ["file"],
    text: "Turn the invoice file or folder at ${arguments.file} into valid XRechnung 3.0 with convert_to_xrechnung (one file), convert_folder_to_xrechnung (a folder), validate_xrechnung (check an XML) and build_xrechnung (corrected fields, with the XRechnung XML as file so it is updated in place). Report both validators' verdicts (KoSIT is authoritative), name each missing field and ask only for values not in the document.",
  }, {
    name: "uebersicht",
    description: "Overview of every converted or validated invoice",
    arguments: [],
    text: "Call open_xrechnung_overview and show me the overview of my XRechnungen. Keep your text answer to one line; I can see the view.",
  }],
  compatibility: { platforms: ["darwin", "win32", "linux"], runtimes: { node: ">=22.13.0" } },
};
fs.writeFileSync(path.join(stage, "manifest.json"), JSON.stringify(manifest, null, 2));
fs.copyFileSync(path.join(root, "README.md"), path.join(stage, "README.md"));

const mcpb = path.join(root, "node_modules", ".bin", "mcpb");
execFileSync(mcpb, ["validate", path.join(stage, "manifest.json")], { stdio: "inherit" });
fs.rmSync(outFile, { force: true });
execFileSync(mcpb, ["pack", stage, outFile], { stdio: "inherit" });
console.log(`\n-> ${path.relative(root, outFile)}`);
