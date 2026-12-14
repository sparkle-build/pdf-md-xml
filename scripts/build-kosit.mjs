// Prepares the KoSIT validator configuration for the browser (run by `npm run dev/build/test`):
//   - compiles the Schematron XSLTs and the report XSL to SaxonJS SEF files (xslt3),
//   - copies scenarios.xml and every XSD into public/kosit with a manifest of the files.
// Output is cached: a SEF is rebuilt only when its XSL is newer.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "kosit");
const out = path.join(root, "public", "kosit");
const xslt3 = path.join(root, "node_modules", ".bin", "xslt3");

const walk = (d) => fs.readdirSync(d, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const rel = (f, base) => path.relative(base, f).split(path.sep).join("/");
const copy = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };

fs.mkdirSync(out, { recursive: true });
const config = path.join(src, "config");
copy(path.join(config, "scenarios.xml"), path.join(out, "scenarios.xml"));

const xsds = walk(config).filter((f) => f.endsWith(".xsd")).map((f) => rel(f, config));
for (const f of xsds) copy(path.join(config, f), path.join(out, "config", f));
// SaxonJS: the unmodified npm build, served as a classic script (see src/engines.ts), with its licence.
const saxon = path.join(root, "node_modules", "saxon-js");
copy(path.join(saxon, "SaxonJS2N.js"), path.join(root, "public", "saxon", "SaxonJS2N.js"));
copy(path.join(saxon, "LICENSE.txt"), path.join(root, "public", "saxon", "LICENSE.txt"));

const framework = walk(path.join(src, "framework-xsd")).filter((f) => f.endsWith(".xsd")).map((f) => rel(f, src));
for (const f of framework) copy(path.join(src, f), path.join(out, f));

// default-report.xsl has one schema-aware pattern (element(*, xs:base64Binary)) that SaxonJS, which is not
// schema-aware, rejects. It only shortens embedded attachments in the HTML view; the patched copy matches the
// UBL/CII binary-object elements by name instead. The verdict logic is untouched.
const reportDir = path.join(out, "build");
fs.mkdirSync(reportDir, { recursive: true });
const patched = fs.readFileSync(path.join(config, "resources", "default-report.xsl"), "utf8").replace(
  'match="element(*, xs:base64Binary)/text()"',
  'match="*[local-name() = (\'EmbeddedDocumentBinaryObject\', \'AttachmentBinaryObject\', \'IncludedBinaryObject\')]/text()"');
if (patched.includes("element(*, xs:base64Binary)")) throw new Error("default-report.xsl patch did not apply");
fs.writeFileSync(path.join(reportDir, "default-report.xsl"), patched);
copy(path.join(config, "resources", "xrechnung-report.xsl"), path.join(reportDir, "xrechnung-report.xsl"));

const xsls = walk(config).filter((f) => f.endsWith("-validation.xsl") && f.includes(`${path.sep}resources${path.sep}`))
  .map((f) => [f, rel(f, config)]);
xsls.push([path.join(reportDir, "xrechnung-report.xsl"), "resources/xrechnung-report.xsl"]);
const sefs = {};
for (const [file, key] of xsls) {
  const target = path.join(out, "sef", key.replace(/\.xsl$/, ".sef.json"));
  sefs[key] = rel(target, out);
  if (fs.existsSync(target) && fs.statSync(target).mtimeMs >= fs.statSync(file).mtimeMs) continue;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  process.stdout.write(`compiling ${key} … `);
  execFileSync(xslt3, [`-xsl:${file}`, `-export:${target}`, "-nogo", "-relocate:on"], { stdio: ["ignore", "ignore", "inherit"] });
  console.log("ok");
}
fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify({ xsds: xsds.map((f) => `config/${f}`), framework, sefs }, null, 1));
console.log(`kosit: ${xsds.length} XSDs, ${framework.length} framework XSDs, ${Object.keys(sefs).length} SEFs -> public/kosit`);
