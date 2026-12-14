// Builds an agent plugin from the extension (.mcpb) and the agent-neutral skills/ into build/plugins/<agent>/.
//   node scripts/pack-plugin.mjs claude            build only
//   node scripts/pack-plugin.mjs claude --publish  build and force-push it as the single commit of branch claude-plugin
// Run `npm run pack:extension` first (npm run publish:plugin does both). See agents/README.md.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const agent = process.argv[2] || "claude";
const publish = process.argv.includes("--publish");
const mcpb = path.join(root, "build", `xrechnung-validator-${pkg.version}.mcpb`);
if (!fs.existsSync(mcpb)) throw new Error(`${path.relative(root, mcpb)} is missing: run npm run pack:extension first`);
const out = path.join(root, "build", "plugins", agent);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

if (agent === "claude") {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "agents", "claude", "plugin.json"), "utf8"));
  manifest.version = pkg.version;
  fs.mkdirSync(path.join(out, ".claude-plugin"));
  fs.copyFileSync(path.join(root, "agents", "claude", "assets", "icon.png"), path.join(out, ".claude-plugin", "icon.png"));
  fs.writeFileSync(path.join(out, ".claude-plugin", "plugin.json"), JSON.stringify(manifest, null, 2) + "\n");
  fs.cpSync(path.join(root, "skills"), path.join(out, "skills"), { recursive: true });
  fs.copyFileSync(mcpb, path.join(out, "xrechnung-validator.mcpb"));
  fs.copyFileSync(path.join(root, "LICENSE"), path.join(out, "LICENSE"));
  fs.writeFileSync(path.join(out, "README.md"), `# XRechnung Validator ${pkg.version} (Claude plugin)

Turns invoices into valid German e-invoices (XRechnung 3.0, UBL). It reads PDFs with a text layer or embedded
ZUGFeRD/Factur-X XML, scans and photos (with Docling), CSV and any XML. Every result is checked twice: by the
official KoSIT validator (Java, run locally) and by a second validator on the same KoSIT rules. Outputs go into a
folder next to each invoice: the XRechnung XML, a readable PDF with the XML attached, both reports and the fields.

Install in Claude Code:

\`\`\`
/plugin marketplace add sparkle-build/pdf-md-xml
/plugin install xrechnung@xrechnung-tools
\`\`\`

Then type \`/xrechnung:xrechnung <file or folder>\` or ask for an XRechnung. Needs Java 11+ (otherwise a Java runtime
is downloaded once). This branch is built by \`npm run publish:plugin\` from the main branch of
https://github.com/sparkle-build/pdf-md-xml; do not edit it by hand.
`);
} else {
  throw new Error(`unknown agent "${agent}" (known: claude); see agents/README.md`);
}
console.log(`-> ${path.relative(root, out)}`);

if (publish) {
  const branch = `${agent}-plugin`;
  const remote = execFileSync("git", ["remote", "get-url", "origin"], { cwd: root, encoding: "utf8" }).trim();
  const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const git = (...a) => execFileSync("git", a, { cwd: out, stdio: "inherit" });
  git("init", "-q", "-b", branch);
  git("add", "-A");
  git("-c", "user.name=xrechnung-release", "-c", "user.email=noreply@users.noreply.github.com", "commit", "-q",
    "-m", `XRechnung Validator ${pkg.version} (${agent} plugin, built from main ${sha})`);
  execFileSync("git", ["push", "-f", remote, `${branch}:${branch}`], { cwd: out, stdio: "inherit" });
  fs.rmSync(path.join(out, ".git"), { recursive: true, force: true });
  console.log(`published to ${branch}`);
}
