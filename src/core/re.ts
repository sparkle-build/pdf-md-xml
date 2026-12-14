// Python-style regexes in JS: \w and \b in JS are ASCII-only, but invoice text is German ("Übertrag", "Fälligkeit").
// U() rewrites \w, \W and \b to Unicode-aware forms and always sets the "u" flag.
const W = "\\p{L}\\p{N}_";
const B = `(?:(?<=[${W}])(?![${W}])|(?<![${W}])(?=[${W}]))`;

const cache = new Map<string, RegExp>();

export function U(src: string, flags = ""): RegExp {
  const key = src + "\u0000" + flags;
  const hit = cache.get(key);
  if (hit) { hit.lastIndex = 0; return hit; }
  let out = "", inClass = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      const n = src[i + 1];
      i++;
      if (n === "w") out += inClass ? W : `[${W}]`;
      else if (n === "W") out += inClass ? "\\P{L}" : `[^${W}]`; // only used outside classes in practice
      else if (n === "b" && !inClass) out += B;
      else if (n === "-" && !inClass) out += "-";
      else out += "\\" + n;
      continue;
    }
    if (c === "[" && !inClass) inClass = true;
    else if (c === "]" && inClass) inClass = false;
    out += c;
  }
  const re = new RegExp(out, flags.includes("u") ? flags : flags + "u");
  cache.set(key, re);
  return re;
}

/** All matches' first group (or whole match), like Python re.findall with at most one group. */
export function findall(re: RegExp, s: string): string[] {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  return [...s.matchAll(g)].map((m) => (m.length > 1 ? m[1] : m[0]));
}
