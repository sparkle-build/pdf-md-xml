import { expect, it } from "vitest";
import { doctagsToMarkdown } from "../src/core/doctags";
import { fromText } from "../src/core/ingest";

const L = "<loc_10><loc_20><loc_300><loc_40>";
const sample = `<doctag><section_header_level_1>${L}Rechnung</section_header_level_1>
<text>${L}Rechnungsnummer: R-77</text><text>${L}Rechnungsdatum: 03.12.2026</text>
<otsl>${L}<ched>Pos<ched>Beschreibung<ched>Menge<ched>Einzelpreis<ched>Gesamt<nl>
<fcel>1<fcel>Beratung<fcel>3 Std<fcel>90,00 €<fcel>270,00 €<nl>
<fcel>2<fcel>Reisekosten<fcel>1<fcel>45,50<fcel>45,50<nl>
<ecel><fcel>Summe<lcel><lcel><fcel>315,50<nl></otsl>
<unordered_list><list_item>${L}Zahlbar bis 17.12.2026</list_item></unordered_list><page_break></doctag><end_of_utterance>`;

it("converts DocTags to Markdown the text heuristics can read", () => {
  const md = doctagsToMarkdown(sample);
  expect(md).toContain("## Rechnung");
  expect(md).toContain("| Pos | Beschreibung | Menge | Einzelpreis | Gesamt |");
  expect(md).toContain("| 1 | Beratung | 3 Std | 90,00 € | 270,00 € |");
  expect(md).toContain("- Zahlbar bis 17.12.2026");
  expect(md).not.toMatch(/loc_|<\w+>/);
  const [inv] = fromText(md);
  expect([inv.number, inv.issue_date]).toEqual(["R-77", "2026-12-03"]);
  expect(inv.lines.map((l) => [l.name, l.quantity, l.unit, l.unit_price])).toEqual([
    ["Beratung", "3", "HUR", "90"], ["Reisekosten", "1", "C62", "45.5"]]);
});
