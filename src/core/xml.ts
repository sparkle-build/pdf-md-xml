// XML parsing and XPath that work the same in the browser and in Node (tests, future .mcpb): xmldom + xpath.
import { DOMParser } from "@xmldom/xmldom";
import xpath from "xpath";

export const NS = {
  cac: "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
  cbc: "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
  inv: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  cn: "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2",
  rsm: "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100",
  ram: "urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100",
  udt: "urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100",
  s: "http://www.xoev.de/de/validator/framework/1/scenarios",
  svrl: "http://purl.oclc.org/dsdl/svrl",
  rep: "http://www.xoev.de/de/validator/varl/1",
  in: "http://www.xoev.de/de/validator/framework/1/createreportinput",
  h: "http://www.w3.org/1999/xhtml",
};
export const select = xpath.useNamespaces(NS);

export class XmlError extends Error {
  constructor(message: string, public line?: number, public column?: number) { super(message); }
}

/** Parse strictly: any well-formedness error throws XmlError. DTDs/entities are not resolved by xmldom. */
export function parseXml(text: string): Document {
  let err: XmlError | null = null;
  const doc = new DOMParser({
    onError: (level: string, msg: string) => {
      if (level !== "warning" && !err) {
        const m = /line:(\d+),col:(\d+)/.exec(msg);
        err = new XmlError(msg.replace(/\s*@#\[line:.*$/s, "").trim(), m ? +m[1] : undefined, m ? +m[2] : undefined);
      }
    },
  }).parseFromString(text, "text/xml") as unknown as Document;
  if (err) throw err;
  if (!doc.documentElement) throw new XmlError("No root element");
  return doc;
}

/** Normalised string value of an XPath (like XPath string(), whitespace collapsed). */
export function text(node: Node | null | undefined, path: string): string {
  if (!node) return "";
  return String(select(`string(${path})`, node) ?? "").replace(/\s+/g, " ").trim();
}
/** Same, keeping line breaks (payment terms with #SKONTO# lines). */
export function raw(node: Node | null | undefined, path: string): string {
  if (!node) return "";
  return String(select(`string(${path})`, node) ?? "").trim();
}
export function nodes(node: Node | null | undefined, path: string): Element[] {
  return node ? (select(path, node) as Element[]) : [];
}
export const first = (node: Node | null | undefined, path: string): Element | null => nodes(node, path)[0] ?? null;

export const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const localName = (el: Element) => el.localName || el.nodeName.replace(/^.*:/, "");
