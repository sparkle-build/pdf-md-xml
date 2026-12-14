// Port of the KoSIT validator check pipeline (itplr-kosit/validator, DefaultCheck), driven by the same files:
//   1. parse (well-formedness)          4. Schematron: EN16931 + XRechnung, compiled to SaxonJS SEF
//   2. scenario match (scenarios.xml,   5. createReportInput (checked against createReportInput.xsd) ->
//      itself checked against scenarios.xsd)   report XSL -> accept/reject + the official HTML Prüfbericht
//   3. XML Schema via libxml2 (xmllint-wasm), the same engine the Python version used
// Engines and file access are injected so the same code runs in the browser and in Node (tests, .mcpb).
import { XMLSerializer } from "@xmldom/xmldom";
import { parseKositReport } from "./kosit";
import { NS, XmlError, first, localName, nodes, parseXml, select, text } from "./xml";

export interface Message { source: "xml" | "schema" | "schematron"; level: "error" | "warning" | "information"; text: string; code: string; location: string }
export interface Result {
  scenario: string | null; accepted: boolean; recommendation: string; messages: Message[];
  reportXml: string; reportHtml: string;
}
export const counts = (r: Result) => ({
  error: r.messages.filter((m) => m.level === "error").length,
  warning: r.messages.filter((m) => m.level === "warning").length,
  information: r.messages.filter((m) => m.level === "information").length,
});

export interface XsdFile { fileName: string; contents: string }
export interface XsdError { message: string; loc?: { lineNumber?: number } | null }
export interface Engines {
  /** SaxonJS (browser or Node build): only transform() and XPath.evaluate() are used. */
  saxon: { transform: (o: object, mode: "sync") => { principalResult: unknown }; XPath: { evaluate: (e: string, ctx: unknown, o?: object) => unknown } };
  /** xmllint-wasm's validateXML. */
  validateXML: (o: { xml: XsdFile[]; schema: XsdFile[]; preload?: XsdFile[] }) => Promise<{ valid: boolean; errors: XsdError[] }>;
  /** Reads a file of public/kosit by its path relative to it. */
  load: (path: string) => Promise<string>;
}

interface Scenario {
  name: string; xml: string; namespaces: Record<string, string>; match: string;
  schemaName: string; schemaPath: string; schematron: { name: string; path: string }[];
  reportPath: string; customLevels: Record<string, string>;
}
const SVRL_KNOWN = new Set(["text", "ns-prefix-in-attribute-values", "active-pattern", "fired-rule", "failed-assert", "successful-report"]);

export class Validator {
  name = "";
  scenarios: Scenario[] = [];
  private xsds: XsdFile[] = [];
  private framework: XsdFile[] = [];
  private sefs: Record<string, string> = {};
  private sefCache = new Map<string, unknown>();

  private constructor(private e: Engines) {}

  static async create(e: Engines): Promise<Validator> {
    const v = new Validator(e);
    const manifest = JSON.parse(await e.load("manifest.json"));
    v.sefs = manifest.sefs;
    v.xsds = await Promise.all(manifest.xsds.map(async (f: string) => ({ fileName: f, contents: await e.load(f) })));
    v.framework = await Promise.all(manifest.framework.map(async (f: string) => ({ fileName: f, contents: await e.load(f) })));
    const scenariosText = await e.load("scenarios.xml");
    // same guard as the Java validator: the configuration must conform to scenarios.xsd
    const check = await e.validateXML({ xml: [{ fileName: "scenarios.xml", contents: scenariosText }],
      schema: [v.fw("scenarios.xsd")], preload: v.framework.filter((f) => !f.fileName.endsWith("/scenarios.xsd")) });
    if (!check.valid) throw new Error("scenarios.xml does not conform to scenarios.xsd: " + check.errors.map((x) => x.message).join("; "));
    const doc = parseXml(scenariosText);
    const ser = new XMLSerializer();
    v.name = text(doc.documentElement, "s:name");
    v.scenarios = nodes(doc.documentElement, "s:scenario").map((el) => ({
      name: text(el, "s:name"), xml: ser.serializeToString(el as never),
      namespaces: Object.fromEntries(nodes(el, "s:namespace").map((n) => [n.getAttribute("prefix")!, (n.textContent || "").trim()])),
      match: text(el, "s:match"),
      schemaName: text(el, "s:validateWithXmlSchema/s:resource/s:name"),
      schemaPath: "config/" + text(el, "s:validateWithXmlSchema/s:resource/s:location"),
      schematron: nodes(el, "s:validateWithSchematron/s:resource").map((r) => ({ name: text(r, "s:name"), path: text(r, "s:location") })),
      reportPath: text(el, "s:createReport/s:resource/s:location"),
      customLevels: Object.fromEntries(nodes(el, "s:createReport/s:customLevel").map((c) => [(c.textContent || "").trim(), c.getAttribute("level")!])),
    }));
    return v;
  }

  private fw(name: string) { return this.framework.find((f) => f.fileName.endsWith("/" + name))!; }

  private async sef(xslPath: string): Promise<unknown> {
    const p = this.sefs[xslPath];
    if (!p) throw new Error(`no compiled stylesheet for ${xslPath}`);
    if (!this.sefCache.has(p)) this.sefCache.set(p, JSON.parse(await this.e.load(p)));
    return this.sefCache.get(p);
  }

  private parsed(xml: string) {
    return this.e.saxon.XPath.evaluate("parse-xml($x)", null, { params: { x: xml } });
  }

  async validate(xml: string, reference = "upload.xml"): Promise<Result> {
    const msgs: Message[] = [];
    let doc: Document;
    try {
      doc = parseXml(xml);
    } catch (err) {
      const e = err as XmlError;
      return { scenario: null, accepted: false, recommendation: "Kein wohlgeformtes XML", reportXml: "", reportHtml: "",
        messages: [{ source: "xml", level: "error", text: e.message, code: "", location: e.line ? `line ${e.line}, column ${e.column}` : "" }] };
    }
    const node = this.parsed(xml);
    const sc = this.scenarios.find((s) => this.e.saxon.XPath.evaluate(`boolean(${s.match})`, node, { namespaceContext: s.namespaces }) === true);
    if (!sc) {
      const root = doc.documentElement;
      const cid = String(select("string(/*/*[local-name()='CustomizationID'] | /*/*[local-name()='ExchangedDocumentContext']/*/*[local-name()='ID'])", doc) || "");
      return { scenario: null, accepted: false, recommendation: "Kein passendes Prüfszenario", reportXml: "", reportHtml: "",
        messages: [{ source: "xml", level: "error", code: "", location: "",
          text: `No XRechnung 3.0 scenario matches root <${localName(root)}> (${root.namespaceURI}) with specification identifier ` +
            `'${cid || "none"}'. Expected a UBL Invoice/CreditNote or CII CrossIndustryInvoice whose CustomizationID / GuidelineID is ` +
            `'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0'.` }] };
    }

    // XML Schema
    const main = this.xsds.find((f) => f.fileName === sc.schemaPath)!;
    const xsd = await this.e.validateXML({ xml: [{ fileName: reference, contents: xml }], schema: [main], preload: this.xsds.filter((f) => f !== main) });
    const parts: string[] = [];
    const schemaErrors = xsd.errors.map((e) => ({ message: e.message.replace(/^Schemas validity error : /, "").trim(), line: e.loc?.lineNumber }));
    parts.push(`<in:validationResultsXmlSchema>${resource(sc.schemaName, sc.schemaPath.replace(/^config\//, ""))}` +
      schemaErrors.map((e) => `<in:xmlSyntaxError><in:message>${xesc(e.message)}</in:message><in:severityCode>SEVERITY_ERROR</in:severityCode>` +
        (e.line ? `<in:rowNumber>${e.line}</in:rowNumber>` : "") + `</in:xmlSyntaxError>`).join("") + `</in:validationResultsXmlSchema>`);
    for (const e of schemaErrors) msgs.push({ source: "schema", level: "error", text: e.message, code: "", location: e.line ? `line ${e.line}` : "" });

    // Schematron (skipped on schema errors, like the Java validator)
    if (xsd.valid) {
      for (const s of sc.schematron) {
        const out = this.e.saxon.transform({ stylesheetInternal: await this.sef(s.path), sourceNode: node, destination: "serialized" }, "sync");
        const svrl = parseXml(String(out.principalResult)).documentElement;
        for (const c of Array.from(svrl.childNodes))
          if (c.nodeType !== 1 || !SVRL_KNOWN.has(localName(c as Element))) svrl.removeChild(c); // SchXslt extras; JAXB drops them
        parts.push(`<in:validationResultsSchematron>${resource(s.name, s.path)}<in:results>${new XMLSerializer().serializeToString(svrl as never)}</in:results></in:validationResultsSchematron>`);
        for (const fa of nodes(svrl, "svrl:failed-assert | svrl:successful-report")) {
          const code = fa.getAttribute("id") || "";
          const flag = sc.customLevels[code] || fa.getAttribute("flag") || "error";
          const level = ({ fatal: "error", info: "information" } as Record<string, string>)[flag] || flag;
          msgs.push({ source: "schematron", level: level as Message["level"], code, location: fa.getAttribute("location") || "",
            text: text(fa, "svrl:text") });
        }
      }
    }

    const hash = await sha256b64(xml);
    const reportInput = `<in:createReportInput xmlns:in="${NS.in}" xmlns:s="${NS.s}" xmlns:svrl="${NS.svrl}" frameworkVersion="1.0.0">` +
      `<in:engine><in:name>pdf-md-xml (browser port of KoSIT validator)</in:name></in:engine>` +
      `<in:timestamp>${new Date().toISOString().replace(/\.\d+Z$/, "Z")}</in:timestamp>` +
      `<in:documentIdentification><in:documentHash><in:hashAlgorithm>SHA-256</in:hashAlgorithm><in:hashValue>${hash}</in:hashValue></in:documentHash>` +
      `<in:documentReference>${xesc(reference)}</in:documentReference></in:documentIdentification>` +
      sc.xml + parts.join("") + `</in:createReportInput>`;
    const inputCheck = await this.e.validateXML({ xml: [{ fileName: "createReportInput.xml", contents: reportInput }],
      schema: [this.fw("createReportInput.xsd")], preload: this.framework.filter((f) => !f.fileName.endsWith("createReportInput.xsd")) });
    if (!inputCheck.valid) throw new Error("internal: createReportInput invalid: " + inputCheck.errors.map((e) => e.message).join("; "));

    const report = this.e.saxon.transform({ stylesheetInternal: await this.sef(sc.reportPath), sourceText: reportInput,
      stylesheetParams: { "input-document": node }, destination: "serialized" }, "sync");
    const reportXml = String(report.principalResult);
    const rep = parseXml(reportXml);
    const accepted = nodes(rep, "/rep:report/rep:assessment[1]/rep:accept[1]").length > 0;
    const recommendation = text(first(rep, "(//h:p[starts-with(normalize-space(), 'Bewertung')])[1]"), ".");
    const html = first(rep, "/rep:report/rep:assessment/*/rep:explanation/h:html");
    // Findings as the report states them (rep:message, levels after the scenario's customLevel handling), exactly
    // like the Java validator's report, so both validators are compared on the same artefact.
    const reported = parseKositReport(reportXml).messages;
    const order = { error: 0, warning: 1, information: 2 };
    msgs.sort((a, b) => order[a.level] - order[b.level]);
    return { scenario: sc.name, accepted, recommendation: recommendation || (accepted ? "Annehmen" : "Zurückweisen"),
      messages: reported.length || !msgs.length ? reported : msgs,
      reportXml, reportHtml: html ? "<!DOCTYPE html>\n" + new XMLSerializer().serializeToString(html as never) : "" };
  }
}

const xesc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const resource = (name: string, loc: string) => `<s:resource><s:name>${xesc(name)}</s:name><s:location>${xesc(loc)}</s:location></s:resource>`;

async function sha256b64(s: string): Promise<string> {
  const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  let bin = "";
  new Uint8Array(buf).forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin);
}
