// Packs the Claude Desktop extension (.mcpb): MCP server bundled with esbuild, the built browser app (dist/) as
// its UI and KoSIT data, and the three runtime packages that are shipped unmodified (SaxonJS, xmllint-wasm, pdf.js).
// Run `npm run build` first; `npm run pack:extension` does both.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const stage = path.join(root, "build", "extension");
const outFile = path.join(root, "build", `pdf-md-xml-${pkg.version}.mcpb`);
if (!fs.existsSync(path.join(root, "dist", "kosit", "manifest.json"))) throw new Error("dist/ is missing: run npm run build first");

fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, "server"), { recursive: true });

const runtime = ["saxon-js", "xmllint-wasm", "pdfjs-dist"];
await build({
  entryPoints: [path.join(root, "extension", "server.ts")],
  outfile: path.join(stage, "server", "index.cjs"),
  bundle: true, platform: "node", format: "cjs", target: "node22",
  external: runtime, define: { __VERSION__: JSON.stringify(pkg.version) }, logLevel: "warning",
});
fs.cpSync(path.join(root, "dist"), path.join(stage, "app"), { recursive: true });

const deps = Object.fromEntries(runtime.map((n) => [n, JSON.parse(fs.readFileSync(path.join(root, "node_modules", n, "package.json"), "utf8")).version]));
fs.writeFileSync(path.join(stage, "server", "package.json"), JSON.stringify({ name: "pdf-md-xml-server", private: true, dependencies: deps }, null, 1));
execFileSync("npm", ["install", "--omit=dev", "--omit=optional", "--ignore-scripts", "--no-package-lock", "--no-audit", "--no-fund"],
  { cwd: path.join(stage, "server"), stdio: "inherit" });
// pdf.js: only the legacy Node build (and CMaps for CID fonts) is used
const pdfjs = path.join(stage, "server", "node_modules", "pdfjs-dist");
for (const d of ["build", "web", "image_decoders", "types", "standard_fonts", "wasm", "iccs"]) fs.rmSync(path.join(pdfjs, d), { recursive: true, force: true });
for (const f of fs.readdirSync(path.join(pdfjs, "legacy"), { recursive: true }))
  if (/\.(map|d\.mts|d\.ts)$|sandbox|viewer|image_decoders/.test(f)) fs.rmSync(path.join(pdfjs, "legacy", f), { recursive: true, force: true });

const manifest = {
  manifest_version: "0.3",
  name: "pdf-md-xml",
  display_name: "XRechnung Converter & Validator",
  version: pkg.version,
  description: "Convert invoices (PDF, CSV, XML) to XRechnung 3.0 and validate them with the official KoSIT rules, locally.",
  long_description: "Converts PDF invoices (text layer or embedded ZUGFeRD/Factur-X XML), CSV and any XML into XRechnung 3.0 UBL, " +
    "validates them with the KoSIT XRechnung 3.0.2 configuration (XSD + EN16931 + XRechnung Schematron) and writes the XML, a readable PDF " +
    "with the XML attached and the KoSIT Prüfbericht. Includes the browser UI (open_validator_ui), where scans and photos are read with " +
    "Granite-Docling on WebGPU. Everything runs on this computer.",
  author: { name: "sparkle-build" },
  repository: { type: "git", url: "https://github.com/sparkle-build/pdf-md-xml" },
  license: "Apache-2.0 (KoSIT configuration); SaxonJS under the Saxonica licence (server/node_modules/saxon-js/LICENSE.txt)",
  keywords: ["xrechnung", "e-invoice", "kosit", "ubl", "zugferd", "validator"],
  server: {
    type: "node",
    entry_point: "server/index.cjs",
    mcp_config: { command: "node", args: ["${__dirname}/server/index.cjs"], env: {} },
  },
  tools: [
    { name: "open_validator_ui", description: "Start the local validator web app and open it in the browser" },
    { name: "convert_to_xrechnung", description: "Convert a PDF/CSV/XML invoice to XRechnung and validate it (writes XML, PDF, report)" },
    { name: "validate_xrechnung", description: "Validate a UBL/CII invoice XML with the KoSIT XRechnung rules" },
    { name: "build_xrechnung", description: "Build and validate an XRechnung from (corrected) invoice fields" },
  ],
  compatibility: { platforms: ["darwin", "win32", "linux"], runtimes: { node: ">=22.13.0" } },
};
fs.writeFileSync(path.join(stage, "manifest.json"), JSON.stringify(manifest, null, 2));
fs.copyFileSync(path.join(root, "README.md"), path.join(stage, "README.md"));

const mcpb = path.join(root, "node_modules", ".bin", "mcpb");
execFileSync(mcpb, ["validate", path.join(stage, "manifest.json")], { stdio: "inherit" });
fs.rmSync(outFile, { force: true });
execFileSync(mcpb, ["pack", stage, outFile], { stdio: "inherit" });
console.log(`\n-> ${path.relative(root, outFile)}`);
