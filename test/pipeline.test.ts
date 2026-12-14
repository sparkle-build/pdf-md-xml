import fs from "node:fs";
import { Decimal } from "../src/core/num";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { nodeDeps, nodeValidator, samples } from "./engines";
import { processFile, build } from "../src/core/pipeline";
import { fromText, parseDate } from "../src/core/ingest";
import { totals } from "../src/core/model";
import { parseXml, text } from "../src/core/xml";

const load = (n: string) => new Uint8Array(fs.readFileSync(path.join(samples, n)));
const run = async (n: string, bytes = load(n)) => processFile(n, bytes, "auto", await nodeValidator(), await nodeDeps());
const errors = (o: { validation: { messages: { level: string; code: string }[] } }) =>
  new Set(o.validation.messages.filter((m) => m.level === "error").map((m) => m.code));

describe("conversion", () => {
  it.each(["invoice.csv", "order-export.xml", "01.01a-INVOICE_uncefact.xml"])("%s converts to accepted XRechnung", async (n) => {
    const o = await run(n);
    expect(o.validation.messages.filter((m) => m.level === "error")).toEqual([]);
    expect(o.validation.accepted).toBe(true);
    expect(new TextDecoder().decode(o.pdf.slice(0, 4))).toBe("%PDF");
    expect(parseXml(o.xml).documentElement.localName).toBe("Invoice");
  }, 60000);

  it("CII keeps totals and is checked as received", async () => {
    const o = await run("01.01a-INVOICE_uncefact.xml");
    const due = text(parseXml(fs.readFileSync(path.join(samples, "01.01a-INVOICE_uncefact.xml"), "utf8")).documentElement, "//*[local-name()='DuePayableAmount']");
    expect(totals(o.invoice).payable.eq(new Decimal(due))).toBe(true);
    expect(o.original?.accepted).toBe(true);
  }, 60000);

  it("business rule errors are reported", async () => {
    const o = await run("invoice.csv");
    o.invoice.buyer_reference = ""; o.invoice.seller.city = "";
    o.invoice.order_reference = ""; o.invoice.project_reference = "";
    const r = await build(o.invoice, await nodeValidator());
    expect(r.validation.accepted).toBe(false);
    expect([...errors(r)]).toEqual(expect.arrayContaining(["BR-DE-15", "BR-DE-3"]));
  }, 60000);

  it("text PDF: fields, round trip through the attached XML", async () => {
    const o = await run("scanned-style-invoice.pdf");
    const inv = o.invoice;
    expect([inv.number, inv.issue_date, inv.buyer_reference]).toEqual(["NL-2026-118", "2026-12-05", "14-0815-42"]);
    expect([inv.seller.vat_id, inv.iban]).toEqual(["DE811569869", "DE75512108001245126199"]);
    expect(inv.lines.length).toBe(2);
    expect(totals(inv).gross.toFixed(2)).toBe("1892.10");
    expect([...errors(o)]).toEqual(["PEPPOL-EN16931-R010"]);
    inv.buyer.email = "rechnung@lfd.example";
    const fixed = await build(inv, await nodeValidator());
    expect(fixed.validation.accepted).toBe(true);
    const again = await run("out.pdf", new Uint8Array(fixed.pdf));
    expect(again.original?.accepted).toBe(true);
    expect(again.invoice.number).toBe("NL-2026-118");
  }, 60000);

  it("construction final invoice (text layer, discount, prepayments)", async () => {
    const o = await run("construction-final-invoice.pdf");
    const inv = o.invoice;
    expect([inv.number, inv.issue_date, inv.type_code]).toEqual(["SR-2026/017", "2026-12-01", "877"]);
    expect([inv.period_start, inv.period_end, inv.project_reference]).toEqual(["2026-10-01", "2026-11-30", "P-4711"]);
    expect([inv.seller.name, inv.seller.street, inv.seller.postcode]).toEqual(["Holzbau Beispiel GmbH", "Werkstraße 4", "98765"]);
    expect([inv.buyer.name, inv.buyer.street, inv.buyer.city]).toEqual(["Gemeinde Musterdorf Bauamt", "Rathausplatz 1", "Musterdorf"]);
    expect([inv.seller.vat_id, inv.seller.tax_number, inv.iban]).toEqual(["DE999999999", "123/456/78901", "DE02120300000000202051"]);
    expect([inv.seller.contact_name, inv.seller.phone]).toEqual(["Petra Probe", "0123/45678"]);
    expect(inv.lines.map((l) => [l.quantity, l.unit])).toEqual([["1", "LS"], ["18.5", "MTK"], ["12", "HUR"], ["1", "LS"]]);
    expect(inv.lines[1].name).toBe("Holzkonstruktion Carport inkl. Montage und Befestigungsmittel");
    const t = totals(inv);
    expect([t.net, t.allowances, t.tax, t.gross, t.prepaid, t.payable].map((d) => d.toFixed(2)))
      .toEqual(["5541.40", "166.24", "1021.28", "6396.44", "3570.00", "2826.44"]);
    expect(o.notes.some((n) => n.includes("matches the document"))).toBe(true);
    expect(errors(o)).toEqual(new Set(["PEPPOL-EN16931-R020", "PEPPOL-EN16931-R010", "BR-DE-7"]));
    inv.seller.email = "rechnung@holzbau.example"; inv.buyer.email = "bauamt@musterdorf.example";
    const fixed = await build(inv, await nodeValidator());
    expect(fixed.validation.accepted).toBe(true);
    const x = parseXml(fixed.xml).documentElement;
    expect(text(x, "cac:LegalMonetaryTotal/cbc:PayableAmount")).toBe("2826.44");
    expect(text(x, "cac:AllowanceCharge/cbc:MultiplierFactorNumeric")).toBe("3");
  }, 60000);
});

describe("text heuristics", () => {
  it("markdown table", () => {
    const [inv] = fromText(`# Rechnung
Rechnungsnummer: 42
| Pos | Beschreibung | Menge | Einzelpreis | Gesamt |
|---|---|---|---|---|
| 1 | Beratung | 2 Std | 100,00 € | 200,00 € |
| | Summe | | | 200,00 € |
`);
    expect(inv.number).toBe("42");
    expect(inv.lines.length).toBe(1);
    expect(inv.lines[0].unit).toBe("HUR");
  });
  it("dates", () => {
    expect(parseDate("05.12.2026")).toBe("2026-12-05");
    expect(parseDate("2026-12-05")).toBe("2026-12-05");
    expect(parseDate("5 Dec 2026")).toBe("2026-12-05");
  });
});
