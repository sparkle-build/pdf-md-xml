// Runs the official KoSIT validator (Java) next to the app's engine and checks they agree.
// Needs Java 11+ (or network for the Temurin download); skipped when KOSIT_JAVA=0.
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { nodeDeps, nodeValidator, samples } from "./engines";
import { KositDaemon } from "../src/node/kosit-java";
import { compareResults, parseKositReport } from "../src/core/kosit";
import { processFile } from "../src/core/pipeline";

const daemon = new KositDaemon({ configDir: path.resolve(__dirname, "../kosit/config"), cacheDir: process.env.KOSIT_CACHE || "/tmp/pdf-md-xml-cache" });
afterAll(() => daemon.stop());
const both = async (xml: string) => {
  const app = await (await nodeValidator()).validate(xml, "x.xml");
  const k = await daemon.validate(xml);
  return { app, kosit: parseKositReport(k.reportXml), status: k.status };
};
const read = (f: string) => fs.readFileSync(path.join(samples, f), "utf8");

describe.skipIf(process.env.KOSIT_JAVA === "0")("KoSIT Java validator vs app", () => {
  it.each(["01.01a-INVOICE_ubl.xml", "01.01a-INVOICE_uncefact.xml"])("%s: both accept", async (f) => {
    const r = await both(read(f));
    expect(r.status).toBe(200);
    expect(r.kosit.accepted).toBe(true);
    expect(compareResults(r.app, r.kosit)).toEqual({ agree: true, differences: [] });
  }, 180000);

  it("schema error: both reject", async () => {
    const r = await both(read("01.01a-INVOICE_ubl.xml").replace("<cbc:IssueDate>", "<cbc:Bogus>x</cbc:Bogus><cbc:IssueDate>"));
    expect(r.status).toBe(406);
    expect(compareResults(r.app, r.kosit).agree).toBe(true);
  }, 180000);

  it("business-rule errors from converted PDFs agree", async () => {
    for (const f of ["construction-final-invoice.pdf", "scanned-style-invoice.pdf", "invoice.csv"]) {
      const o = await processFile(f, new Uint8Array(fs.readFileSync(path.join(samples, f))), "auto", await nodeValidator(), await nodeDeps());
      const r = await both(o.xml);
      expect(compareResults(r.app, r.kosit), f).toEqual({ agree: true, differences: [] });
    }
  }, 180000);

  it("malformed input: both reject", async () => {
    const r = await both("<a>");
    expect(r.app.accepted || r.kosit.accepted).toBe(false);
    expect(r.kosit.messages.length).toBeGreaterThan(0);
  }, 180000);

  const dir = process.env.XRECHNUNG_TESTSUITE;
  it.skipIf(!dir)("XRechnung test suite: same verdict and findings, as-is and after conversion", async () => {
    const files = fs.readdirSync(dir!).filter((f) => f.endsWith(".xml"));
    const diffs: string[] = [];
    for (const f of files) {
      const xml = fs.readFileSync(path.join(dir!, f), "utf8");
      const a = await both(xml);
      const c1 = compareResults(a.app, a.kosit);
      if (!c1.agree) diffs.push(`${f}: ${c1.differences.join(" ")}`);
      const o = await processFile(f, new TextEncoder().encode(xml), "auto", await nodeValidator(), await nodeDeps());
      const b = await both(o.xml);
      const c2 = compareResults(b.app, b.kosit);
      if (!c2.agree) diffs.push(`${f} (converted): ${c2.differences.join(" ")}`);
    }
    expect(diffs).toEqual([]);
  }, 900000);
});
