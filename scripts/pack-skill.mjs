// Packs the xrechnung skill (plugins/xrechnung/skills/xrechnung) as build/xrechnung-skill.zip for upload in
// Claude (Settings -> Capabilities -> Skills -> Upload skill). The zip holds the folder xrechnung/ with SKILL.md.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skills = path.join(root, "plugins", "xrechnung", "skills");
const skill = fs.readFileSync(path.join(skills, "xrechnung", "SKILL.md"), "utf8");
if (!/^---\nname: xrechnung\ndescription: .+\n---\n/.test(skill)) throw new Error("SKILL.md: front matter with name and description expected");
const out = path.join(root, "build", "xrechnung-skill.zip");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.rmSync(out, { force: true });
execFileSync("zip", ["-r", "-X", out, "xrechnung"], { cwd: skills, stdio: "inherit" });
console.log(`-> ${path.relative(root, out)}`);
