// Reading a KoSIT report (the XML the Java validator returns, same format as the app's own report) and comparing
// the two validators' results.
import type { Message, Result } from "./validator";
import { first, nodes, parseXml, text } from "./xml";
import { XMLSerializer } from "@xmldom/xmldom";

export function parseKositReport(reportXml: string): Result {
  const rep = parseXml(reportXml);
  const accepted = nodes(rep, "/rep:report/rep:assessment[1]/rep:accept[1]").length > 0;
  const scenario = text(rep, "/rep:report/rep:scenarioMatched/s:scenario/s:name") || null;
  const recommendation = text(first(rep, "(//h:p[starts-with(normalize-space(), 'Bewertung')])[1]"), ".");
  const html = first(rep, "/rep:report/rep:assessment/*/rep:explanation/h:html");
  const messages: Message[] = nodes(rep, "//rep:message").map((m) => {
    const id = m.getAttribute("id") || "";
    const line = m.getAttribute("lineNumber");
    return {
      source: id.startsWith("val-xsd") ? "schema" : id.startsWith("val-sch") ? "schematron" : "xml",
      level: (m.getAttribute("level") || "error") as Message["level"],
      code: id.startsWith("val-xsd") ? "" : m.getAttribute("code") || "",
      location: m.getAttribute("xpathLocation") || (line ? `line ${line}` : ""),
      text: (m.textContent || "").replace(/\s+/g, " ").trim(),
    };
  });
  // the Java tool reports unreadable input only inside the HTML
  if (!scenario && !messages.length) {
    const why = text(first(rep, "//h:td[@title='error-message']"), ".");
    if (why) messages.push({ source: "xml", level: "error", code: "", location: "", text: why });
  }
  const order = { error: 0, warning: 1, information: 2 };
  messages.sort((a, b) => order[a.level] - order[b.level]);
  return { scenario, accepted, recommendation: recommendation || (accepted ? "Annehmen" : "Zurückweisen"), messages, reportXml,
    reportHtml: html ? "<!DOCTYPE html>\n" + new XMLSerializer().serializeToString(html as never) : "" };
}

export interface Comparison { agree: boolean; differences: string[] }

/** Same verdict, same scenario and the same (level, rule) findings? Schema messages are compared by count only,
 *  since Xerces (Java) and libxml2 (app) word them differently. */
export function compareResults(app: Result, kosit: Result): Comparison {
  const d: string[] = [];
  if (app.accepted !== kosit.accepted) d.push(`Verdict differs: app ${app.accepted ? "accepts" : "rejects"}, KoSIT ${kosit.accepted ? "accepts" : "rejects"}.`);
  if ((app.scenario || "") !== (kosit.scenario || "")) d.push(`Scenario differs: app "${app.scenario || "none"}", KoSIT "${kosit.scenario || "none"}".`);
  const key = (m: Message) => `${m.level} ${m.code}`;
  const bag = (r: Result) => {
    const b = new Map<string, number>();
    for (const m of r.messages) if (m.source === "schematron") b.set(key(m), (b.get(key(m)) || 0) + 1);
    return b;
  };
  const a = bag(app), k = bag(kosit);
  for (const x of new Set([...a.keys(), ...k.keys()])) {
    const na = a.get(x) || 0, nk = k.get(x) || 0;
    if (na !== nk) d.push(`${x}: app ${na}×, KoSIT ${nk}×.`);
  }
  const sa = app.messages.filter((m) => m.source !== "schematron" && m.level === "error").length;
  const sk = kosit.messages.filter((m) => m.source !== "schematron" && m.level === "error").length;
  if ((sa > 0) !== (sk > 0)) d.push(`Schema/XML errors: app ${sa}, KoSIT ${sk}.`);
  return { agree: d.length === 0, differences: d };
}
