"""Python port of the KoSIT validator's check pipeline (https://github.com/itplr-kosit/validator).

Same steps as the Java DefaultCheck, driven by the same files:
  1. parse (well-formedness)
  2. pick the scenario whose <match> XPath fits, from the XRechnung scenarios.xml
     (that file is itself checked against the validator's scenarios.xsd)
  3. XML Schema (UBL 2.1 Invoice/CreditNote or UN/CEFACT CII D16B)
  4. Schematron (EN16931 + XRechnung, precompiled XSLT, run with Saxon-HE)
  5. build a createReportInput document (checked against createReportInput.xsd + svrl-kosit.xsd)
     and run the scenario's report XSL on it, which gives the accept/reject verdict
"""
from __future__ import annotations

import base64
import hashlib
import threading
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from lxml import etree

ROOT = Path(__file__).resolve().parents[2] / "resources" / "kosit"
CONFIG = ROOT / "config"
FRAMEWORK_XSD = ROOT / "framework-xsd"

NS_S = "http://www.xoev.de/de/validator/framework/1/scenarios"
NS_IN = "http://www.xoev.de/de/validator/framework/1/createreportinput"
NS_SVRL = "http://purl.oclc.org/dsdl/svrl"
NS_REP = "http://www.xoev.de/de/validator/varl/1"
FRAMEWORK_VERSION = "1.0.0"
_SVRL_KNOWN = {"text", "ns-prefix-in-attribute-values", "active-pattern", "fired-rule",
               "failed-assert", "successful-report"}


@dataclass
class Message:
    source: str          # "xml", "schema" or "schematron"
    level: str           # error | warning | information
    text: str
    code: str = ""       # rule id, e.g. BR-DE-1
    location: str = ""   # XPath or line:column

    def as_dict(self) -> dict:
        return self.__dict__.copy()


@dataclass
class Result:
    scenario: str | None
    accepted: bool
    recommendation: str
    messages: list[Message] = field(default_factory=list)
    report_xml: str = ""   # KoSIT VARL report (rep:report)
    report_html: str = ""  # the human-readable Prüfbericht embedded in it

    @property
    def errors(self) -> list[Message]:
        return [m for m in self.messages if m.level == "error"]

    def as_dict(self) -> dict:
        return {
            "scenario": self.scenario,
            "accepted": self.accepted,
            "recommendation": self.recommendation,
            "counts": {lvl: sum(m.level == lvl for m in self.messages) for lvl in ("error", "warning", "information")},
            "messages": [m.as_dict() for m in self.messages],
        }


class _Scenario:
    def __init__(self, el: etree._Element):
        q = lambda n: f"{{{NS_S}}}{n}"
        self.element = el
        self.name = el.findtext(q("name")).strip()
        self.namespaces = {n.get("prefix"): n.text.strip() for n in el.findall(q("namespace"))}
        self.match = el.findtext(q("match")).strip()
        self.schema_name = el.findtext(f"{q('validateWithXmlSchema')}/{q('resource')}/{q('name')}").strip()
        self.schema_path = CONFIG / el.findtext(f"{q('validateWithXmlSchema')}/{q('resource')}/{q('location')}").strip()
        self.schematron = [
            (r.findtext(q("name")).strip(), CONFIG / r.findtext(q("location")).strip())
            for r in el.findall(f"{q('validateWithSchematron')}/{q('resource')}")
        ]
        self.report_path = CONFIG / el.findtext(f"{q('createReport')}/{q('resource')}/{q('location')}").strip()
        self.custom_levels = {c.text.strip(): c.get("level") for c in el.iter(q("customLevel"))}
        self.accept_match = (el.findtext(q("acceptMatch")) or "").strip()


class Validator:
    """Loads the configuration once; `validate()` is thread-safe (Saxon calls are serialised)."""

    def __init__(self, scenarios_file: Path = CONFIG / "scenarios.xml"):
        from saxonche import PySaxonProcessor

        self._lock = threading.Lock()
        self._proc = PySaxonProcessor(license=False)
        tree = etree.parse(str(scenarios_file))
        scenarios_xsd = etree.XMLSchema(etree.parse(str(FRAMEWORK_XSD / "scenarios.xsd")))
        if not scenarios_xsd.validate(tree):  # same guard the Java validator applies to its config
            raise ValueError(f"scenarios.xml does not conform to scenarios.xsd: {scenarios_xsd.error_log}")
        self._report_input_xsd = etree.XMLSchema(etree.parse(str(FRAMEWORK_XSD / "createReportInput.xsd")))
        self.name = tree.findtext(f"{{{NS_S}}}name")
        self.scenarios = [_Scenario(e) for e in tree.getroot().findall(f"{{{NS_S}}}scenario")]
        self._schemas: dict[Path, etree.XMLSchema] = {}
        self._xslt: dict[Path, object] = {}

    # -- cached resources -------------------------------------------------
    def _schema(self, path: Path) -> etree.XMLSchema:
        if path not in self._schemas:
            self._schemas[path] = etree.XMLSchema(etree.parse(str(path)))
        return self._schemas[path]

    def _stylesheet(self, path: Path):
        if path not in self._xslt:
            self._xslt[path] = self._proc.new_xslt30_processor().compile_stylesheet(stylesheet_file=str(path))
        return self._xslt[path]

    def _matches(self, sc: _Scenario, node) -> bool:
        xp = self._proc.new_xpath_processor()
        for p, uri in sc.namespaces.items():
            xp.declare_namespace(p, uri)
        xp.set_context(xdm_item=node)
        return xp.effective_boolean_value(sc.match)

    # -- the check --------------------------------------------------------
    def validate(self, xml: bytes | str, reference: str = "upload.xml") -> Result:
        data = xml.encode("utf-8") if isinstance(xml, str) else xml
        msgs: list[Message] = []
        try:
            doc = etree.fromstring(data, etree.XMLParser(resolve_entities=False, no_network=True))
        except etree.XMLSyntaxError as e:
            return Result(None, False, "Kein wohlgeformtes XML",
                          [Message("xml", "error", e.msg, location=f"line {e.lineno}, column {e.offset}")])

        with self._lock:
            node = self._proc.parse_xml(xml_text=data.decode("utf-8"))
            sc = next((s for s in self.scenarios if self._matches(s, node)), None)
            if sc is None:
                root = etree.QName(doc)
                cid = doc.xpath("string(/*/*[local-name()='CustomizationID'] | "
                                "/*/*[local-name()='ExchangedDocumentContext']/*/*[local-name()='ID'])")
                return Result(None, False, "Kein passendes Prüfszenario", [Message(
                    "xml", "error",
                    f"No XRechnung 3.0 scenario matches root <{root.localname}> ({root.namespace}) with "
                    f"specification identifier '{cid or 'none'}'. Expected a UBL Invoice/CreditNote or CII "
                    f"CrossIndustryInvoice whose CustomizationID / GuidelineID is "
                    f"'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0'.")])

            report_input = self._report_input(data, reference, sc)
            schema = self._schema(sc.schema_path)
            schema_ok = schema.validate(doc)
            xs = etree.SubElement(report_input, f"{{{NS_IN}}}validationResultsXmlSchema")
            xs.append(self._resource(sc.schema_name, sc.schema_path))
            for err in schema.error_log:
                lvl = "warning" if err.level_name == "WARNING" else "error"
                msgs.append(Message("schema", lvl, err.message, location=f"line {err.line}, column {err.column}"))
                e = etree.SubElement(xs, f"{{{NS_IN}}}xmlSyntaxError")
                etree.SubElement(e, f"{{{NS_IN}}}message").text = err.message
                etree.SubElement(e, f"{{{NS_IN}}}severityCode").text = (
                    "SEVERITY_WARNING" if lvl == "warning" else "SEVERITY_ERROR")
                etree.SubElement(e, f"{{{NS_IN}}}rowNumber").text = str(err.line)
                etree.SubElement(e, f"{{{NS_IN}}}columnNumber").text = str(err.column)

            if schema_ok:  # the Java validator also skips Schematron on schema errors
                for name, path in sc.schematron:
                    svrl = etree.fromstring(self._stylesheet(path).transform_to_string(xdm_node=node).encode("utf-8"))
                    for extra in [c for c in svrl if not isinstance(c.tag, str) or etree.QName(c).localname not in _SVRL_KNOWN]:
                        svrl.remove(extra)  # SchXslt extras (metadata, suppressed-rule); JAXB drops them in Java
                    res = etree.SubElement(report_input, f"{{{NS_IN}}}validationResultsSchematron")
                    res.append(self._resource(name, path))
                    etree.SubElement(res, f"{{{NS_IN}}}results").append(svrl)
                    for fa in svrl.iter(f"{{{NS_SVRL}}}failed-assert", f"{{{NS_SVRL}}}successful-report"):
                        code = fa.get("id", "")
                        flag = sc.custom_levels.get(code) or fa.get("flag", "error")
                        level = {"fatal": "error", "info": "information"}.get(flag, flag)
                        msgs.append(Message("schematron", level,
                                            " ".join((fa.findtext(f"{{{NS_SVRL}}}text") or "").split()),
                                            code, fa.get("location", "")))

            if not self._report_input_xsd.validate(report_input):
                raise RuntimeError(f"internal: createReportInput invalid: {self._report_input_xsd.error_log}")

            report_doc = self._proc.parse_xml(xml_text=etree.tostring(report_input, encoding="unicode"))
            exe = self._stylesheet(sc.report_path)
            exe.set_parameter("input-document", node)
            report_xml = exe.transform_to_string(xdm_node=report_doc)
            exe.clear_parameters()

        report = etree.fromstring(report_xml.encode("utf-8"))
        accepted = bool(report.xpath("/rep:report/rep:assessment[1]/rep:accept[1]", namespaces={"rep": NS_REP}))
        ns = {"rep": NS_REP, "h": "http://www.w3.org/1999/xhtml"}
        rec = " ".join(report.xpath("string((//h:p[starts-with(normalize-space(), 'Bewertung')])[1])", namespaces=ns).split())
        html = report.xpath("/rep:report/rep:assessment/*/rep:explanation/h:html", namespaces=ns)
        report_html = etree.tostring(html[0], method="html", encoding="unicode") if html else ""
        order = {"error": 0, "warning": 1, "information": 2}
        msgs.sort(key=lambda m: order.get(m.level, 3))
        return Result(sc.name, accepted, rec or ("Annehmen" if accepted else "Zurückweisen"), msgs, report_xml, report_html)

    def _report_input(self, data: bytes, reference: str, sc: _Scenario) -> etree._Element:
        E = lambda parent, tag, text=None: _sub(parent, f"{{{NS_IN}}}{tag}", text)
        root = etree.Element(f"{{{NS_IN}}}createReportInput", frameworkVersion=FRAMEWORK_VERSION,
                             nsmap={"in": NS_IN, "s": NS_S, "svrl": NS_SVRL})
        eng = E(root, "engine")
        E(eng, "name", "pdf-md-xml (Python port of KoSIT validator)")
        E(root, "timestamp", datetime.now(timezone.utc).isoformat(timespec="seconds"))
        ident = E(root, "documentIdentification")
        h = E(ident, "documentHash")
        E(h, "hashAlgorithm", "SHA-256")
        E(h, "hashValue", base64.b64encode(hashlib.sha256(data).digest()).decode())
        E(ident, "documentReference", reference)
        root.append(_copy(sc.element))
        return root

    @staticmethod
    def _resource(name: str, path: Path) -> etree._Element:
        r = etree.Element(f"{{{NS_S}}}resource")
        _sub(r, f"{{{NS_S}}}name", name)
        _sub(r, f"{{{NS_S}}}location", path.relative_to(CONFIG).as_posix())
        return r


def _sub(parent, tag, text=None):
    e = etree.SubElement(parent, tag)
    if text is not None:
        e.text = text
    return e


def _copy(el):
    return etree.fromstring(etree.tostring(el))


_default: Validator | None = None


def validator() -> Validator:
    global _default
    if _default is None:
        _default = Validator()
    return _default
