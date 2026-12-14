import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { nodeValidator } from "./engines";

const samples = path.resolve(__dirname, "samples");
const read = (f: string) => fs.readFileSync(path.join(samples, f), "utf8");

describe("KoSIT validator port", () => {
  it.each(["01.01a-INVOICE_ubl.xml", "01.01a-INVOICE_uncefact.xml"])("accepts official sample %s", async (f) => {
    const r = await (await nodeValidator()).validate(read(f));
    expect(r.accepted).toBe(true);
    expect(r.scenario).toMatch(/^EN16931 XRechnung/);
    expect(r.recommendation).toContain("anzunehmen");
    expect(r.reportHtml).toContain("Prüfbericht");
  });
  it("reports schema errors and skips schematron", async () => {
    const r = await (await nodeValidator()).validate(read("01.01a-INVOICE_ubl.xml").replace("<cbc:IssueDate>", "<cbc:Bogus>x</cbc:Bogus><cbc:IssueDate>"));
    expect(r.accepted).toBe(false);
    expect(r.messages.filter((m) => m.level === "error").every((m) => m.source === "schema")).toBe(true);
  });
  it("handles malformed and unknown documents", async () => {
    const v = await nodeValidator();
    expect((await v.validate("<a>")).messages[0].source).toBe("xml");
    const r = await v.validate("<x/>");
    expect(r.scenario).toBeNull();
  });
});
