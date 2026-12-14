// DocTags (Granite-Docling output) -> Markdown, so the same text heuristics as for any Markdown apply.
// Elements carry four <loc_N> tokens (bounding box) that are dropped. Tables are OTSL:
// <fcel> cell with text, <ecel> empty, <lcel>/<ucel>/<xcel> merged with left/up/both, <ched>/<rhed>/<srow> headers, <nl> row end.

const LOC = /<loc_\d+>/g;
const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const clean = (s: string) => unesc(s.replace(LOC, "").replace(/<\/?[a-z_]+\d*>/g, " ")).replace(/[ \t]+/g, " ").trim();

export function otslToMarkdown(body: string): string {
  const rows: string[][] = [];
  let row: string[] = [];
  let headerRows = 0, rowHasHeader = false;
  const toks = body.replace(LOC, "").split(/(<(?:fcel|ecel|lcel|ucel|xcel|ched|rhed|srow|nl)>)/);
  let cell: string | null = null;
  const flush = () => { if (cell !== null) row.push(clean(cell).replace(/\|/g, "\\|")); cell = null; };
  for (const t of toks) {
    const m = /^<(\w+)>$/.exec(t);
    if (!m) { if (cell !== null) cell += t; continue; }
    flush();
    switch (m[1]) {
      case "nl":
        if (row.length) { rows.push(row); if (rowHasHeader && rows.length === headerRows + 1) headerRows++; }
        row = []; rowHasHeader = false; break;
      case "ched": rowHasHeader = true; cell = ""; break;
      case "lcel": case "ucel": case "xcel": case "ecel": row.push(""); break;
      default: cell = "";
    }
  }
  flush();
  if (row.length) rows.push(row);
  if (!rows.length) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...Array(width - r.length).fill("")];
  // header: the leading <ched> rows merged into one, else the first row
  const nHead = Math.max(1, headerRows);
  const head = pad(rows[0]).map((_, i) => rows.slice(0, nHead).map((r) => r[i] || "").filter(Boolean).join(" "));
  const out = [`| ${head.join(" | ")} |`, `|${" --- |".repeat(width)}`];
  for (const r of rows.slice(nHead)) out.push(`| ${pad(r).join(" | ")} |`);
  return out.join("\n");
}

function list(body: string, ordered: boolean, depth = 0): string {
  const out: string[] = [];
  let n = 1;
  for (const m of body.matchAll(/<list_item>([\s\S]*?)<\/list_item>|<(ordered_list|unordered_list)>([\s\S]*?)<\/\2>/g)) {
    if (m[1] !== undefined) out.push(`${"  ".repeat(depth)}${ordered ? `${n++}.` : "-"} ${clean(m[1])}`);
    else out.push(list(m[3], m[2] === "ordered_list", depth + 1));
  }
  return out.join("\n");
}

export function doctagsToMarkdown(doctags: string): string {
  const src = doctags.replace(/<\/?doctag>/g, "").replace(/<end_of_utterance>/g, "");
  const out: string[] = [];
  const re = /<(\w+)>([\s\S]*?)<\/\1>|<page_break>/g;
  for (const m of src.matchAll(re)) {
    if (m[0] === "<page_break>") { out.push("---"); continue; }
    const [, tag, body] = m;
    const h = /^section_header_level_(\d)$/.exec(tag);
    if (h) out.push(`${"#".repeat(Math.min(6, +h[1] + 1))} ${clean(body)}`);
    else if (tag === "title") out.push(`# ${clean(body)}`);
    else if (tag === "otsl") out.push(otslToMarkdown(body));
    else if (tag === "ordered_list" || tag === "unordered_list") out.push(list(body, tag === "ordered_list"));
    else if (tag === "picture" || tag === "chart") {
      const cap = /<caption>([\s\S]*?)<\/caption>/.exec(body);
      if (cap) out.push(`*${clean(cap[1])}*`);
    } else if (tag === "code") out.push("```\n" + unesc(body.replace(LOC, "").replace(/<_[^>]*_>/g, "")).trim() + "\n```");
    else {
      const t = clean(body);
      if (t) out.push(t);
    }
  }
  return out.join("\n\n").trim();
}
